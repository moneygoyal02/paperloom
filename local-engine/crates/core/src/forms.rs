//! The form of a document that is put together from the pages of several files.
//!
//! A field a reader can fill in is two things in a PDF: what a page shows of it - a widget, one
//! of the page's annotations - and its entry in the list of all fields, which the document's
//! catalog holds apart from the pages. Pages that are taken over into another document bring
//! their widgets along; the list stays behind with the catalog. Without the list the fields are
//! still drawn, with what was typed into them, but no reader offers them for filling in.
//!
//! So the list of a file is read before its catalog is left behind (`form_of`), and one list is
//! written for the pages that are in the new document (`Forms::write`).

use std::collections::BTreeSet;

use lopdf::{decode_text_string, text_string, Dictionary, Document, Object, ObjectId};

use crate::pages::references_of;

/// How deep fields may hang below one another.
const DEPTH: usize = 32;

/// What one file says about its form.
pub struct FormOf {
    /// The top fields; the fields below them are named by their `/Kids`.
    fields: Vec<ObjectId>,
    /// The fonts that the text of fields is drawn with (`/DR`).
    resources: Option<Dictionary>,
    /// How the text of a field looks where the field does not say (`/DA`), and where it stands (`/Q`).
    appearance: Option<Object>,
    alignment: Option<Object>,
    /// The file asks readers to draw the fields themselves.
    needs_appearances: bool,
    /// What the file says about signatures in it.
    signatures: i64,
}

/// The form of `document`, with the object numbers the document has now. `None` without fields.
pub fn form_of(document: &Document) -> Option<FormOf> {
    let form = document.catalog().ok()?.get(b"AcroForm").ok()?;
    let (_, Object::Dictionary(form)) = document.dereference(form).ok()? else { return None };
    let fields = references_of(form, b"Fields", document);
    if fields.is_empty() {
        return None;
    }
    let stated = |key: &[u8]| form.get(key).ok().and_then(|value| document.dereference(value).ok()).map(|(_, value)| value);
    Some(FormOf {
        fields,
        resources: stated(b"DR").and_then(|value| value.as_dict().ok()).cloned(),
        appearance: stated(b"DA").filter(|value| matches!(value, Object::String(..))).cloned(),
        alignment: stated(b"Q").filter(|value| matches!(value, Object::Integer(_))).cloned(),
        needs_appearances: stated(b"NeedAppearances").and_then(|value| value.as_bool().ok()).unwrap_or(false),
        signatures: stated(b"SigFlags").and_then(|value| value.as_i64().ok()).unwrap_or(0),
    })
}

/// The forms of the files that come together in one document, in the order of the files.
#[derive(Default)]
pub struct Forms {
    parts: Vec<FormOf>,
}

impl Forms {
    pub fn add(&mut self, form: Option<FormOf>) {
        self.parts.extend(form);
    }

    /// Write the list of fields for a document that has these pages. Returns the object the
    /// catalog has to name, and how many fields were given another name.
    ///
    /// A field is listed when one of the pages shows it. A field of a page that did not come
    /// along is not listed, and nothing of it is kept alive through the list.
    ///
    /// Two files may use the same name for a field - two copies of one form do so for every
    /// field. Within one document that would make them one field with one value, so the later
    /// one gets a name of its own and both keep what was typed into them.
    pub fn write(self, document: &mut Document, pages: &[ObjectId]) -> (Option<ObjectId>, usize) {
        let mut shown = BTreeSet::new();
        for &page in pages {
            if let Ok(dictionary) = document.get_dictionary(page) {
                shown.extend(references_of(dictionary, b"Annots", document));
            }
        }

        let mut fields = Vec::new();
        let mut renamed = 0;
        let mut names_before: BTreeSet<String> = BTreeSet::new();
        let mut resources = Dictionary::new();
        let (mut appearance, mut alignment, mut needs_appearances, mut signatures) = (None, None, false, 0);
        for part in self.parts {
            let listed_before = fields.len();
            let on_the_pages: Vec<ObjectId> = part.fields.into_iter().filter(|&field| is_shown(document, field, &shown, 0)).collect();
            // A new name must not be one that this file uses itself, for a field further down.
            let mut names_here: BTreeSet<String> = on_the_pages.iter().filter_map(|&field| name_of(document, field)).collect();
            for field in on_the_pages {
                if let Some(name) = name_of(document, field).filter(|name| names_before.contains(name)) {
                    let other = (2..100_000).map(|number| format!("{name} ({number})")).find(|other| !names_before.contains(other) && !names_here.contains(other));
                    if let (Some(other), Ok(dictionary)) = (other, document.get_dictionary_mut(field)) {
                        dictionary.set("T", text_string(&other));
                        names_here.insert(other);
                        renamed += 1;
                    }
                }
                fields.push(Object::Reference(field));
            }
            names_before.extend(names_here);
            if fields.len() == listed_before {
                // Nothing of this file's form is in the document, so what it says for all its fields is not needed.
                continue;
            }
            if let Some(more) = part.resources {
                join(document, &mut resources, &more);
            }
            appearance = appearance.or(part.appearance);
            alignment = alignment.or(part.alignment);
            needs_appearances |= part.needs_appearances;
            signatures |= part.signatures;
        }
        if fields.is_empty() {
            return (None, 0);
        }

        let mut form = Dictionary::new();
        form.set("Fields", fields);
        if !resources.is_empty() {
            form.set("DR", resources);
        }
        if let Some(appearance) = appearance {
            form.set("DA", appearance);
        }
        if let Some(alignment) = alignment {
            form.set("Q", alignment);
        }
        if needs_appearances {
            form.set("NeedAppearances", true);
        }
        if signatures != 0 {
            form.set("SigFlags", signatures);
        }
        (Some(document.add_object(form)), renamed)
    }
}

fn name_of(document: &Document, field: ObjectId) -> Option<String> {
    document.get_dictionary(field).ok()?.get(b"T").ok().and_then(|name| decode_text_string(name).ok())
}

/// Whether one of the pages shows this field or a field below it. Fields below it that no page
/// shows are taken off its list on the way.
fn is_shown(document: &mut Document, id: ObjectId, shown: &BTreeSet<ObjectId>, depth: usize) -> bool {
    let Ok(field) = document.get_dictionary(id) else { return false };
    if !field.has(b"Kids") {
        return shown.contains(&id);
    }
    if depth > DEPTH {
        return false;
    }
    let below = references_of(field, b"Kids", document);
    let kept: Vec<Object> = below.into_iter().filter(|&kid| is_shown(document, kid, shown, depth + 1)).map(Object::Reference).collect();
    let any = !kept.is_empty();
    if let Ok(field) = document.get_dictionary_mut(id) {
        field.set("Kids", kept);
    }
    any
}

/// Add to `resources` what `more` has and `resources` lacks, kind by kind (fonts, mostly). Where
/// both have an entry of the same name, the first one stays: fields that were drawn keep their
/// look in any case, because every field carries its own picture of itself.
fn join(document: &Document, resources: &mut Dictionary, more: &Dictionary) {
    for (kind, entries) in more.iter() {
        let entries = document.dereference(entries).map(|(_, entries)| entries).unwrap_or(entries);
        let Object::Dictionary(entries) = entries else {
            if !resources.has(kind) {
                resources.set(kind.clone(), entries.clone());
            }
            continue;
        };
        // What is there may be named by a reference; here it becomes a list of its own.
        let present = match resources.get(kind).ok().map(|present| document.dereference(present).map(|(_, present)| present).unwrap_or(present)) {
            Some(Object::Dictionary(present)) => present.clone(),
            Some(_) => continue,
            None => Dictionary::new(),
        };
        let mut joined = present;
        for (name, entry) in entries.iter() {
            if !joined.has(name) {
                joined.set(name.clone(), entry.clone());
            }
        }
        resources.set(kind.clone(), joined);
    }
}

#[cfg(test)]
mod tests {
    use lopdf::dictionary;

    use super::*;

    /// A document with one page per name; the page shows a text field of that name, and the
    /// fields are listed in the catalog.
    fn form(names: &[&str]) -> Document {
        let mut document = Document::with_version("1.7");
        let font = document.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
        let mut pages = Vec::new();
        let mut fields = Vec::new();
        for name in names {
            let page = document.new_object_id();
            let field = document.add_object(dictionary! {
                "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "T" => Object::string_literal(*name), "V" => Object::string_literal(format!("value of {name}")),
                "Rect" => vec![72.into(), 700.into(), 300.into(), 720.into()], "P" => page,
            });
            document.objects.insert(page, Object::Dictionary(dictionary! { "Type" => "Page", "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()], "Annots" => vec![Object::Reference(field)] }));
            pages.push(Object::Reference(page));
            fields.push(Object::Reference(field));
        }
        let tree = document.add_object(dictionary! { "Type" => "Pages", "Count" => pages.len() as i64, "Kids" => pages });
        let form = document.add_object(dictionary! { "Fields" => fields, "DR" => dictionary! { "Font" => dictionary! { "Helv" => font } }, "DA" => Object::string_literal("/Helv 0 Tf 0 g") });
        let catalog = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree, "AcroForm" => form });
        document.trailer.set("Root", catalog);
        document
    }

    fn names(document: &Document, form: ObjectId) -> Vec<String> {
        let form = document.get_dictionary(form).unwrap();
        references_of(form, b"Fields", document).into_iter().filter_map(|field| name_of(document, field)).collect()
    }

    #[test]
    fn fields_of_two_files_are_listed_and_equal_names_are_told_apart() {
        let mut forms = Forms::default();
        let mut target = Document::with_version("1.7");
        let mut pages = Vec::new();
        let mut next = 1;
        for mut source in [form(&["name", "city"]), form(&["name", "name (2)", "street"])] {
            source.renumber_objects_with(next);
            next = source.max_id + 1;
            forms.add(form_of(&source));
            pages.extend(source.get_pages().into_values());
            target.objects.extend(std::mem::take(&mut source.objects));
        }
        target.max_id = next - 1;

        let (list, renamed) = forms.write(&mut target, &pages);
        let list = list.expect("a form");
        assert_eq!(names(&target, list), ["name", "city", "name (3)", "name (2)", "street"]);
        assert_eq!(renamed, 1);
        let dictionary = target.get_dictionary(list).unwrap();
        assert!(dictionary.get(b"DR").and_then(Object::as_dict).and_then(|resources| resources.get(b"Font")).and_then(Object::as_dict).is_ok_and(|fonts| fonts.has(b"Helv")));
        assert!(dictionary.has(b"DA"));
    }

    #[test]
    fn a_field_of_a_page_that_stays_behind_is_not_listed() {
        let mut source = form(&["kept", "left"]);
        let mut forms = Forms::default();
        forms.add(form_of(&source));
        let pages: Vec<ObjectId> = source.get_pages().into_values().collect();
        // The second page goes, with its annotations - as the tools do it.
        let gone = references_of(source.get_dictionary(pages[1]).unwrap(), b"Annots", &source);
        for id in gone.into_iter().chain([pages[1]]) {
            source.objects.remove(&id);
        }
        let (list, renamed) = forms.write(&mut source, &pages[..1]);
        assert_eq!(names(&source, list.expect("a form")), ["kept"]);
        assert_eq!(renamed, 0);

        // And without any page that shows a field, there is no form.
        let mut source = form(&["only"]);
        let mut forms = Forms::default();
        forms.add(form_of(&source));
        assert!(forms.write(&mut source, &[]).0.is_none());
    }

    #[test]
    fn a_group_keeps_the_buttons_that_are_on_the_pages() {
        let mut document = form(&["first"]);
        let page = document.get_pages().into_values().next().unwrap();
        let group = document.new_object_id();
        let on_the_page = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "Parent" => group, "Rect" => vec![0.into(), 0.into(), 10.into(), 10.into()] });
        let elsewhere = document.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "Parent" => group, "Rect" => vec![20.into(), 0.into(), 30.into(), 10.into()] });
        document.objects.insert(group, Object::Dictionary(dictionary! { "FT" => "Btn", "T" => Object::string_literal("plan"), "Kids" => vec![Object::Reference(on_the_page), Object::Reference(elsewhere)] }));
        let first = references_of(document.get_dictionary(page).unwrap(), b"Annots", &document)[0];
        document.get_dictionary_mut(page).unwrap().set("Annots", vec![Object::Reference(first), Object::Reference(on_the_page)]);
        let catalog_form = document.catalog().unwrap().get(b"AcroForm").unwrap().as_reference().unwrap();
        document.get_dictionary_mut(catalog_form).unwrap().set("Fields", vec![Object::Reference(first), Object::Reference(group)]);

        let mut forms = Forms::default();
        forms.add(form_of(&document));
        let (list, _) = forms.write(&mut document, &[page]);
        assert_eq!(names(&document, list.expect("a form")), ["first", "plan"]);
        assert_eq!(references_of(document.get_dictionary(group).unwrap(), b"Kids", &document), [on_the_page]);
    }
}
