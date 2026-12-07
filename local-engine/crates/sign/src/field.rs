//! The signature as a part of the document: the field of the form that carries it, what the
//! document already holds of that kind, and what has to change for one more.
//!
//! A signature is a field of the document's form whose value is a dictionary with the signature
//! in it. One that shows nothing on a page - the visible mark is another matter, and the
//! editor's - still belongs to a page, as a field without any size.

use std::collections::{BTreeMap, BTreeSet};

use paperloom_core::lopdf::{decode_text_string, dictionary, text_string, Dictionary, Document, Object, ObjectId, StringFormat};
use paperloom_core::{EngineError, Outcome};

/// What a document already holds of signatures.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Survey {
    /// The names the fields at the top of the form have.
    pub names: Vec<String>,
    /// How many fields carry a signature.
    pub signed: usize,
    /// What the one who certified the document allows afterwards: 1 nothing, 2 filling in forms
    /// and signing, 3 remarks as well. Nothing for a document that is not certified.
    pub certified: Option<i64>,
}

fn resolve<'a>(document: &'a Document, object: &'a Object) -> Option<&'a Object> {
    document.dereference(object).ok().map(|(_, object)| object)
}

fn entry<'a>(document: &'a Document, dictionary: &'a Dictionary, key: &[u8]) -> Option<&'a Object> {
    dictionary.get(key).ok().and_then(|value| resolve(document, value))
}

/// Fields inside fields are followed this deep.
const DEPTH: usize = 32;

fn count_signed(document: &Document, fields: &[Object], inherited_kind: Option<&[u8]>, seen: &mut BTreeSet<ObjectId>, depth: usize) -> usize {
    if depth > DEPTH {
        return 0;
    }
    let mut signed = 0;
    for field in fields {
        if let Ok(id) = field.as_reference() {
            if !seen.insert(id) {
                continue;
            }
        }
        let Some(Object::Dictionary(field)) = resolve(document, field) else { continue };
        let kind = entry(document, field, b"FT").and_then(|kind| kind.as_name().ok()).or(inherited_kind);
        if kind == Some(b"Sig") && matches!(entry(document, field, b"V"), Some(Object::Dictionary(_))) {
            signed += 1;
        }
        if let Some(Object::Array(kids)) = entry(document, field, b"Kids") {
            signed += count_signed(document, kids, kind, seen, depth + 1);
        }
    }
    signed
}

/// Look at the form of a document and at what its catalog says of a certification.
pub fn survey(document: &Document) -> Survey {
    let mut found = Survey::default();
    let Ok(catalog) = document.catalog() else { return found };
    if let Some(Object::Dictionary(form)) = entry(document, catalog, b"AcroForm") {
        if let Some(Object::Array(fields)) = entry(document, form, b"Fields") {
            found.names = fields
                .iter()
                .filter_map(|field| resolve(document, field))
                .filter_map(|field| field.as_dict().ok())
                .filter_map(|field| field.get(b"T").ok())
                .filter_map(|name| decode_text_string(name).ok())
                .collect();
            found.signed = count_signed(document, fields, None, &mut BTreeSet::new(), 0);
        }
    }
    if let Some(Object::Dictionary(permissions)) = entry(document, catalog, b"Perms") {
        if let Some(Object::Dictionary(signature)) = entry(document, permissions, b"DocMDP") {
            // Without a word about it, a certification allows forms to be filled in and signed.
            let mut allowed = 2;
            if let Some(Object::Array(references)) = entry(document, signature, b"Reference") {
                for reference in references {
                    let Some(Object::Dictionary(reference)) = resolve(document, reference) else { continue };
                    if entry(document, reference, b"TransformMethod").and_then(|method| method.as_name().ok()) != Some(b"DocMDP") {
                        continue;
                    }
                    if let Some(Object::Dictionary(parameters)) = entry(document, reference, b"TransformParams") {
                        if let Some(level) = entry(document, parameters, b"P").and_then(|level| level.as_i64().ok()) {
                            allowed = level;
                        }
                    }
                }
            }
            found.certified = Some(allowed);
        }
    }
    found
}

/// What the signature says about itself.
#[derive(Debug, Clone, Default)]
pub struct Words {
    pub signer: String,
    pub reason: String,
    pub location: String,
    /// When, by the clock of the signer's device, as PDF writes a date.
    pub date: Option<String>,
    /// Certify the document: no change is allowed after this signature.
    pub certify: bool,
}

/// Everything that is added to a document, or changed in it, for one more signature.
pub struct Changes {
    /// Objects that are new, and objects of the document as they have to read from now on.
    pub objects: BTreeMap<ObjectId, Object>,
    /// The number of the dictionary that carries the signature. It is not among `objects`: its
    /// place in the file has to be known to the byte (`update.rs`).
    pub signature: ObjectId,
    /// What that dictionary holds besides the signature itself and the range it covers.
    pub about: Dictionary,
    /// The first number no object has.
    pub free: u32,
    /// The name of the new field.
    pub field: String,
}

fn unexpected(what: &str) -> EngineError {
    EngineError::internal(format!("signing: {what}"))
}

/// `Signature1`, or the first of its kind that no field at the top of the form is called.
fn free_name(taken: &[String]) -> String {
    (1..).map(|number| format!("Signature{number}")).find(|name| !taken.iter().any(|known| known == name)).expect("there is always a next number")
}

/// Where a dictionary keeps what it names under a key.
enum Place {
    /// In an object of its own, which is among the changes now.
    Own(ObjectId),
    /// Inside the dictionary itself.
    Inside,
    /// Nowhere: there is no such entry.
    Missing,
}

/// Find what the dictionary `holder` (which is among the changes) names under `key`. Something
/// that is an object of its own is copied to the changes, so that it can be changed there.
fn place(document: &Document, objects: &mut BTreeMap<ObjectId, Object>, holder: &Dictionary, key: &[u8]) -> Outcome<Place> {
    match holder.get(key) {
        Err(_) | Ok(Object::Null) => Ok(Place::Missing),
        Ok(reference @ Object::Reference(_)) => {
            let (id, object) = document.dereference(reference).map_err(|_| unexpected("a reference leads nowhere"))?;
            let id = id.expect("a reference has a number");
            if matches!(object, Object::Null) {
                return Ok(Place::Missing);
            }
            objects.entry(id).or_insert_with(|| object.clone());
            Ok(Place::Own(id))
        }
        Ok(_) => Ok(Place::Inside),
    }
}

/// A dictionary among the changes that holds a list.
#[derive(Clone, Copy)]
enum Holder {
    /// An object of its own.
    Object(ObjectId),
    /// The form, written inside the catalog with this number.
    FormInside(ObjectId),
}

fn dictionary_of(objects: &mut BTreeMap<ObjectId, Object>, id: ObjectId) -> Option<&mut Dictionary> {
    objects.get_mut(&id).and_then(|object| object.as_dict_mut().ok())
}

fn held_by(objects: &mut BTreeMap<ObjectId, Object>, holder: Holder) -> Outcome<&mut Dictionary> {
    match holder {
        Holder::Object(id) => dictionary_of(objects, id),
        Holder::FormInside(catalog) => dictionary_of(objects, catalog).and_then(|catalog| catalog.get_mut(b"AcroForm").ok()).and_then(|form| form.as_dict_mut().ok()),
    }
    .ok_or_else(|| unexpected("a dictionary of the document is none"))
}

/// Add `item` to the list a dictionary names under `key`: a list of its own, a list inside
/// the dictionary, or one that is not there yet.
fn add_to_list(document: &Document, objects: &mut BTreeMap<ObjectId, Object>, holder: Holder, key: &str, item: Object) -> Outcome<()> {
    let not_a_list = || unexpected("a list of the document is no list");
    let snapshot = held_by(objects, holder)?.clone();
    match place(document, objects, &snapshot, key.as_bytes())? {
        Place::Own(id) => objects.get_mut(&id).and_then(|list| list.as_array_mut().ok()).ok_or_else(not_a_list)?.push(item),
        Place::Inside => held_by(objects, holder)?.get_mut(key.as_bytes()).ok().and_then(|list| list.as_array_mut().ok()).ok_or_else(not_a_list)?.push(item),
        Place::Missing => held_by(objects, holder)?.set(key, Object::Array(vec![item])),
    }
    Ok(())
}

/// What has to be added and changed so that the document holds one more signature field, signed.
/// `page` is the page the field belongs to.
pub fn changes(document: &Document, page: ObjectId, words: &Words, known: &Survey) -> Outcome<Changes> {
    let root = document.trailer.get(b"Root").and_then(Object::as_reference).map_err(|_| unexpected("the document names no catalog"))?;
    let catalog = document.get_dictionary(root).map_err(|_| unexpected("the catalog is no dictionary"))?;
    let page_dictionary = document.get_dictionary(page).map_err(|_| unexpected("the page is no dictionary"))?;

    let mut free = document.max_id.max(document.objects.keys().map(|id| id.0).max().unwrap_or(0)) + 1;
    let mut take = || {
        let id = (free, 0);
        free += 1;
        id
    };
    let signature = take();
    let field = take();
    let name = free_name(&known.names);

    let mut objects: BTreeMap<ObjectId, Object> = BTreeMap::new();
    objects.insert(
        field,
        Object::Dictionary(dictionary! {
            "FT" => "Sig",
            "T" => Object::String(name.clone().into_bytes(), StringFormat::Literal),
            "Type" => "Annot",
            "Subtype" => "Widget",
            // Printed with the page, and not to be moved or deleted.
            "F" => 132,
            "Rect" => vec![0.into(), 0.into(), 0.into(), 0.into()],
            "P" => page,
            "V" => signature,
        }),
    );

    // The page lists the field among what lies on it.
    objects.insert(page, Object::Dictionary(page_dictionary.clone()));
    add_to_list(document, &mut objects, Holder::Object(page), "Annots", Object::Reference(field))?;

    // The form lists the field and says that the document is signed. It is an object of its
    // own, or written inside the catalog, or not there yet.
    objects.insert(root, Object::Dictionary(catalog.clone()));
    let form = match place(document, &mut objects, catalog, b"AcroForm")? {
        Place::Own(id) => Holder::Object(id),
        Place::Inside => Holder::FormInside(root),
        Place::Missing => {
            let id = take();
            objects.insert(id, Object::Dictionary(Dictionary::new()));
            held_by(&mut objects, Holder::Object(root))?.set("AcroForm", id);
            Holder::Object(id)
        }
    };
    add_to_list(document, &mut objects, form, "Fields", Object::Reference(field))?;
    let form_dictionary = held_by(&mut objects, form)?;
    let flags = form_dictionary.get(b"SigFlags").and_then(Object::as_i64).unwrap_or(0);
    // Signatures exist, and the file is to be added to, not written anew.
    form_dictionary.set("SigFlags", flags | 3);

    let mut about = dictionary! {
        "Type" => "Sig",
        "Filter" => "Adobe.PPKLite",
        "SubFilter" => "adbe.pkcs7.detached",
    };
    if let Some(date) = &words.date {
        about.set("M", Object::String(date.clone().into_bytes(), StringFormat::Literal));
    }
    for (key, value) in [("Name", &words.signer), ("Reason", &words.reason), ("Location", &words.location)] {
        if !value.is_empty() {
            about.set(key, text_string(value));
        }
    }
    if words.certify {
        // The signature certifies the document, and allows no change after it.
        about.set(
            "Reference",
            vec![Object::Dictionary(dictionary! {
                "Type" => "SigRef",
                "TransformMethod" => "DocMDP",
                "TransformParams" => dictionary! { "Type" => "TransformParams", "V" => Object::Name(b"1.2".to_vec()), "P" => 1 },
            })],
        );
        let permissions = match place(document, &mut objects, catalog, b"Perms")? {
            Place::Own(id) => dictionary_of(&mut objects, id),
            Place::Inside => dictionary_of(&mut objects, root).and_then(|catalog| catalog.get_mut(b"Perms").ok()).and_then(|permissions| permissions.as_dict_mut().ok()),
            Place::Missing => {
                let catalog = held_by(&mut objects, Holder::Object(root))?;
                catalog.set("Perms", Dictionary::new());
                catalog.get_mut(b"Perms").ok().and_then(|permissions| permissions.as_dict_mut().ok())
            }
        };
        permissions.ok_or_else(|| unexpected("the permissions of the document are no dictionary"))?.set("DocMDP", signature);
    }

    // What was copied to be changed and then was not, stays as it is in the file.
    objects.retain(|id, object| document.objects.get(id) != Some(object));
    Ok(Changes { objects, signature, about, free, field: name })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn simple() -> (Document, ObjectId) {
        let mut document = Document::with_version("1.7");
        let tree = document.new_object_id();
        let page = document.add_object(dictionary! { "Type" => "Page", "Parent" => tree, "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()] });
        document.objects.insert(tree, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![Object::Reference(page)] }));
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree });
        document.trailer.set("Root", catalog);
        (document, page)
    }

    fn words() -> Words {
        Words { signer: "Dana Whitfield".into(), reason: "Approval".into(), location: String::new(), date: Some("D:20261206205053+05'30'".into()), certify: false }
    }

    fn root_of(document: &Document) -> ObjectId {
        document.trailer.get(b"Root").unwrap().as_reference().unwrap()
    }

    #[test]
    fn a_document_without_a_form_gets_one() {
        let (document, page) = simple();
        let known = survey(&document);
        assert_eq!(known, Survey::default());
        let made = changes(&document, page, &words(), &known).unwrap();
        assert_eq!(made.field, "Signature1");
        assert_eq!(made.signature, (4, 0));
        assert_eq!(made.free, 7);
        // The page and the catalog as they read now, the field, and the form.
        assert_eq!(made.objects.keys().copied().collect::<Vec<_>>(), vec![page, root_of(&document), (5, 0), (6, 0)]);
        let field = made.objects[&(5, 0)].as_dict().unwrap();
        assert_eq!(field.get(b"V").unwrap().as_reference().unwrap(), (4, 0));
        assert_eq!(field.get(b"P").unwrap().as_reference().unwrap(), page);
        assert_eq!(field.get(b"F").unwrap().as_i64().unwrap(), 132);
        let form = made.objects[&(6, 0)].as_dict().unwrap();
        assert_eq!(form.get(b"SigFlags").unwrap().as_i64().unwrap(), 3);
        assert_eq!(form.get(b"Fields").unwrap().as_array().unwrap(), &vec![Object::Reference((5, 0))]);
        assert_eq!(made.objects[&root_of(&document)].as_dict().unwrap().get(b"AcroForm").unwrap().as_reference().unwrap(), (6, 0));
        assert_eq!(made.objects[&page].as_dict().unwrap().get(b"Annots").unwrap().as_array().unwrap(), &vec![Object::Reference((5, 0))]);
        assert_eq!(made.about.get(b"Name").unwrap().as_str().unwrap(), b"Dana Whitfield");
        assert_eq!(made.about.get(b"M").unwrap().as_str().unwrap(), b"D:20261206205053+05'30'");
        assert!(!made.about.has(b"Location") && !made.about.has(b"Reference"));
    }

    #[test]
    fn a_form_and_lists_of_their_own_are_changed_where_they_are() {
        let (mut document, page) = simple();
        let other = document.add_object(dictionary! { "FT" => "Tx", "T" => Object::string_literal("Signature1") });
        let fields = document.add_object(Object::Array(vec![Object::Reference(other)]));
        let form = document.add_object(dictionary! { "Fields" => fields, "SigFlags" => 1, "DA" => Object::string_literal("/Helv 0 Tf 0 g") });
        let notes = document.add_object(Object::Array(vec![]));
        let root = root_of(&document);
        document.get_object_mut(root).unwrap().as_dict_mut().unwrap().set("AcroForm", form);
        document.get_object_mut(page).unwrap().as_dict_mut().unwrap().set("Annots", notes);
        let known = survey(&document);
        assert_eq!(known.names, vec!["Signature1".to_string()]);
        assert_eq!(known.signed, 0, "a text field is no signature");
        let made = changes(&document, page, &words(), &known).unwrap();
        assert_eq!(made.field, "Signature2");
        // Neither the catalog nor the page changes: the lists they name do.
        let changed: Vec<ObjectId> = made.objects.keys().copied().collect();
        assert!(!changed.contains(&root) && !changed.contains(&page), "{changed:?}");
        assert_eq!(made.objects[&fields].as_array().unwrap().len(), 2);
        assert_eq!(made.objects[&notes].as_array().unwrap().len(), 1);
        let form = made.objects[&form].as_dict().unwrap();
        assert_eq!(form.get(b"SigFlags").unwrap().as_i64().unwrap(), 3);
        assert!(form.has(b"DA"), "what the form held stays");
    }

    #[test]
    fn a_form_inside_the_catalog_is_changed_there() {
        let (mut document, page) = simple();
        let root = root_of(&document);
        document.get_object_mut(root).unwrap().as_dict_mut().unwrap().set("AcroForm", dictionary! { "Fields" => Vec::<Object>::new() });
        document.get_object_mut(page).unwrap().as_dict_mut().unwrap().set("Annots", Vec::<Object>::new());
        let made = changes(&document, page, &Words { certify: true, ..words() }, &survey(&document)).unwrap();
        let catalog = made.objects[&root].as_dict().unwrap();
        let form = catalog.get(b"AcroForm").unwrap().as_dict().unwrap();
        assert_eq!(form.get(b"Fields").unwrap().as_array().unwrap().len(), 1);
        assert_eq!(form.get(b"SigFlags").unwrap().as_i64().unwrap(), 3);
        assert_eq!(catalog.get(b"Perms").unwrap().as_dict().unwrap().get(b"DocMDP").unwrap().as_reference().unwrap(), made.signature);
        let reference = made.about.get(b"Reference").unwrap().as_array().unwrap()[0].as_dict().unwrap();
        assert_eq!(reference.get(b"TransformParams").unwrap().as_dict().unwrap().get(b"P").unwrap().as_i64().unwrap(), 1);
        assert_eq!(made.objects[&page].as_dict().unwrap().get(b"Annots").unwrap().as_array().unwrap().len(), 1);
    }

    #[test]
    fn signatures_and_certifications_that_are_there_are_counted() {
        let (mut document, page) = simple();
        let certification = document.add_object(dictionary! {
            "Type" => "Sig",
            "Reference" => vec![Object::Dictionary(dictionary! { "TransformMethod" => "DocMDP", "TransformParams" => dictionary! { "P" => 1 } })],
        });
        let approval = document.add_object(dictionary! { "Type" => "Sig" });
        let first = document.add_object(dictionary! { "FT" => "Sig", "T" => Object::string_literal("Signature1"), "V" => certification });
        // A signature below a field that is no signature itself, and an empty signature field.
        let child = document.add_object(dictionary! { "T" => Object::string_literal("inner"), "V" => approval });
        let group = document.add_object(dictionary! { "FT" => "Sig", "T" => Object::string_literal("group"), "Kids" => vec![Object::Reference(child)] });
        let empty = document.add_object(dictionary! { "FT" => "Sig", "T" => Object::string_literal("Signature3") });
        let root = root_of(&document);
        let catalog = document.get_object_mut(root).unwrap().as_dict_mut().unwrap();
        catalog.set("AcroForm", dictionary! { "Fields" => vec![Object::Reference(first), Object::Reference(group), Object::Reference(empty)] });
        catalog.set("Perms", dictionary! { "DocMDP" => certification });
        let known = survey(&document);
        assert_eq!(known.signed, 2);
        assert_eq!(known.certified, Some(1));
        assert_eq!(known.names, vec!["Signature1", "group", "Signature3"]);
        assert_eq!(changes(&document, page, &words(), &known).unwrap().field, "Signature2");
        // A certification that says nothing more allows forms and signatures.
        document.get_object_mut(certification).unwrap().as_dict_mut().unwrap().remove(b"Reference");
        assert_eq!(survey(&document).certified, Some(2));
    }
}
