//! What a signature needs to know of a certificate: who it names, who issued it under which
//! number, how long it is valid, and the public key it certifies.
//!
//! Nothing is judged here - not the issuer's signature, not what the certificate may be used
//! for. That is the business of whoever reads the signed file, with the list of issuers they
//! trust; this tool signs with the certificate its visitor brings.

use crate::der::{self, Malformed, Read, Reader};

/// A moment in universal time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Moment {
    pub year: i64,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
}

/// Days since the first of January 1970 (the calendar every certificate uses).
fn days(year: i64, month: u8, day: u8) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let of_era = year.rem_euclid(400);
    let month = i64::from(month);
    let of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + i64::from(day) - 1;
    let day_of_era = of_era * 365 + of_era / 4 - of_era / 100 + of_year;
    era * 146_097 + day_of_era - 719_468
}

impl Moment {
    /// Seconds since the beginning of 1970.
    pub fn seconds(&self) -> i64 {
        days(self.year, self.month, self.day) * 86_400 + i64::from(self.hour) * 3600 + i64::from(self.minute) * 60 + i64::from(self.second)
    }

    /// The moment so many seconds after the beginning of 1970.
    pub fn of_seconds(seconds: i64) -> Moment {
        let day_count = seconds.div_euclid(86_400);
        let rest = seconds.rem_euclid(86_400);
        // The reverse of `days`.
        let shifted = day_count + 719_468;
        let era = shifted.div_euclid(146_097);
        let day_of_era = shifted.rem_euclid(146_097);
        let of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
        let of_year = day_of_era - (365 * of_era + of_era / 4 - of_era / 100);
        let shifted_month = (5 * of_year + 2) / 153;
        let day = (of_year - (153 * shifted_month + 2) / 5 + 1) as u8;
        let month = (if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 }) as u8;
        let year = of_era + era * 400 + i64::from(month <= 2);
        Moment { year, month, day, hour: (rest / 3600) as u8, minute: (rest % 3600 / 60) as u8, second: (rest % 60) as u8 }
    }

    /// `2027-12-06T15:20:53+00:00`, as the statistics of a job give the end of a certificate's validity.
    pub fn iso(&self) -> String {
        format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}+00:00", self.year, self.month, self.day, self.hour, self.minute, self.second)
    }

    /// A moment as PDF writes it - `D:20261203142500+01'00'`, with or without its zone - in universal time.
    pub fn of_pdf_date(text: &str) -> Option<Moment> {
        let digits = text.strip_prefix("D:")?;
        let (moment, zone) = digits.split_at_checked(14)?;
        if !moment.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        let part = |from: usize, to: usize| -> i64 { moment[from..to].parse().unwrap_or(0) };
        let local = Moment { year: part(0, 4), month: part(4, 6) as u8, day: part(6, 8) as u8, hour: part(8, 10) as u8, minute: part(10, 12) as u8, second: part(12, 14) as u8 };
        if !local.plausible() {
            return None;
        }
        let ahead = match zone.as_bytes() {
            [] | [b'Z'] => 0,
            [sign @ (b'+' | b'-'), h1, h2, b'\'', m1, m2, b'\''] if [h1, h2, m1, m2].iter().all(|digit| digit.is_ascii_digit()) => {
                let minutes = i64::from((h1 - b'0') * 10 + (h2 - b'0')) * 60 + i64::from((m1 - b'0') * 10 + (m2 - b'0'));
                if *sign == b'+' {
                    minutes
                } else {
                    -minutes
                }
            }
            _ => return None,
        };
        Some(Moment::of_seconds(local.seconds() - ahead * 60))
    }

    fn plausible(&self) -> bool {
        (1..=12).contains(&self.month) && (1..=31).contains(&self.day) && self.hour < 24 && self.minute < 60 && self.second < 61
    }

    /// A time as certificates write it: two digits for the year (1950 to 2049) or four.
    fn read(reader: &mut Reader) -> Read<Moment> {
        let found = reader.next()?;
        let text = std::str::from_utf8(found.content).map_err(|_| Malformed)?;
        let (year, rest) = match found.tag {
            der::UTC_TIME => {
                let (digits, rest) = text.split_at_checked(2).ok_or(Malformed)?;
                let short: i64 = digits.parse().map_err(|_| Malformed)?;
                (if short >= 50 { 1900 + short } else { 2000 + short }, rest)
            }
            der::GENERALIZED_TIME => {
                let (digits, rest) = text.split_at_checked(4).ok_or(Malformed)?;
                (digits.parse().map_err(|_| Malformed)?, rest)
            }
            _ => return Err(Malformed),
        };
        // Month, day, hour and minute; the seconds may be left out, and fractions of them are of no interest.
        let rest = rest.strip_suffix('Z').ok_or(Malformed)?;
        let rest = rest.split('.').next().unwrap_or(rest);
        if !matches!(rest.len(), 8 | 10) || !rest.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(Malformed);
        }
        let part = |from: usize| -> u8 { rest.get(from..from + 2).and_then(|digits| digits.parse().ok()).unwrap_or(0) };
        let moment = Moment { year, month: part(0), day: part(2), hour: part(4), minute: part(6), second: part(8) };
        if moment.plausible() {
            Ok(moment)
        } else {
            Err(Malformed)
        }
    }
}

/// The public key a certificate certifies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PublicKey {
    /// The modulus of an RSA key, without leading zeros.
    Rsa { modulus: Vec<u8> },
    /// A point on a named curve, as it is written out: `04`, then its two coordinates.
    Curve { curve: String, point: Vec<u8> },
    /// A key of another kind, by the name of its algorithm.
    Other(String),
}

#[derive(Debug, Clone)]
pub struct Certificate {
    /// The certificate as it came.
    pub der: Vec<u8>,
    /// The name of its issuer, as it stands in the certificate.
    pub issuer: Vec<u8>,
    /// Its number with that issuer, as the content of the integer.
    pub serial: Vec<u8>,
    /// The name of whom it certifies, as it stands in the certificate.
    pub subject: Vec<u8>,
    pub not_before: Moment,
    pub not_after: Moment,
    pub key: PublicKey,
}

/// The names of what a name is made of, as they are shown to a reader.
fn label(kind: &str) -> &str {
    match kind {
        "2.5.4.3" => "Common Name",
        "2.5.4.4" => "Surname",
        "2.5.4.5" => "Serial Number",
        "2.5.4.6" => "Country",
        "2.5.4.7" => "Locality",
        "2.5.4.8" => "State/Province",
        "2.5.4.9" => "Street Address",
        "2.5.4.10" => "Organization",
        "2.5.4.11" => "Organizational Unit",
        "2.5.4.12" => "Title",
        "2.5.4.15" => "Business Category",
        "2.5.4.17" => "Postal Code",
        "2.5.4.20" => "Telephone Number",
        "2.5.4.41" => "Name",
        "2.5.4.42" => "Given Name",
        "2.5.4.43" => "Initials",
        "2.5.4.44" => "Generation Qualifier",
        "2.5.4.46" => "DN Qualifier",
        "2.5.4.65" => "Pseudonym",
        "2.5.4.97" => "Organization Identifier",
        "1.2.840.113549.1.9.1" => "Email Address",
        "0.9.2342.19200300.100.1.1" => "User ID",
        "0.9.2342.19200300.100.1.25" => "Domain Component",
        other => other,
    }
}

/// The text of a string, in whichever of the ways names are written.
fn text(found: der::Item) -> String {
    let units = |size: usize| -> String {
        found
            .content
            .chunks_exact(size)
            .map(|unit| unit.iter().fold(0u32, |code, byte| (code << 8) | u32::from(*byte)))
            .map(|code| char::from_u32(code).unwrap_or('\u{FFFD}'))
            .collect()
    };
    match found.tag {
        der::BMP_STRING => {
            let pairs: Vec<u16> = found.content.chunks_exact(2).map(|pair| u16::from_be_bytes([pair[0], pair[1]])).collect();
            String::from_utf16_lossy(&pairs)
        }
        der::UNIVERSAL_STRING => units(4),
        // The Western characters of the old teletex set, which is all it was ever used for.
        der::T61_STRING => found.content.iter().map(|byte| *byte as char).collect(),
        _ => String::from_utf8_lossy(found.content).into_owned(),
    }
}

/// A name as a reader is shown it: `Common Name: Dana Whitfield, Organization: Example, Country: NO`.
/// (The way pyHanko writes it - the library the first version of the site signed with, and the one
/// that judges signatures in the tests -, so that both say the same of a certificate.)
pub fn friendly(name: &[u8]) -> String {
    let mut parts: Vec<(String, Vec<String>)> = Vec::new();
    let read = |parts: &mut Vec<(String, Vec<String>)>| -> Read<()> {
        let mut sets = Reader::new(name).sequence()?;
        while !sets.done() {
            let mut members = sets.set()?;
            while !members.done() {
                let mut member = members.sequence()?;
                let kind = member.oid()?;
                let value = text(member.next()?);
                let kind = label(&kind).to_string();
                match parts.iter_mut().find(|(known, _)| *known == kind) {
                    Some((_, values)) => values.push(value),
                    None => parts.push((kind, vec![value])),
                }
            }
        }
        Ok(())
    };
    if read(&mut parts).is_err() || parts.is_empty() {
        return String::new();
    }
    // The last part that was read decides the order: a name that ends with its country is turned round.
    let mut shown: Vec<String> = parts.iter().map(|(kind, values)| format!("{kind}: {}", values.iter().rev().cloned().collect::<Vec<_>>().join(", "))).collect();
    if parts.last().is_some_and(|(kind, _)| kind == "Country") {
        shown.reverse();
    }
    shown.reverse();
    let separator = if shown.iter().any(|part| part.contains(',')) { "; " } else { ", " };
    shown.join(separator)
}

impl Certificate {
    pub fn read(bytes: &[u8]) -> Read<Certificate> {
        let mut outer = Reader::new(bytes);
        let whole = outer.expect(der::SEQUENCE)?;
        let mut certificate = Reader::new(whole.content);
        let mut body = certificate.sequence()?;
        // The version, where it is not the first one.
        body.optional(der::context(0))?;
        let serial = body.expect(der::INTEGER)?.content.to_vec();
        body.expect(der::SEQUENCE)?;
        let issuer = body.expect(der::SEQUENCE)?.whole.to_vec();
        let mut validity = body.sequence()?;
        let not_before = Moment::read(&mut validity)?;
        let not_after = Moment::read(&mut validity)?;
        let subject = body.expect(der::SEQUENCE)?.whole.to_vec();
        let mut key_info = body.sequence()?;
        let mut algorithm = key_info.sequence()?;
        let kind = algorithm.oid()?;
        let bits = key_info.expect(der::BIT_STRING)?.content;
        // The first byte says how many bits of the last one do not count: none, for a key.
        let (&unused, key_bytes) = bits.split_first().ok_or(Malformed)?;
        if unused != 0 {
            return Err(Malformed);
        }
        let key = match kind.as_str() {
            "1.2.840.113549.1.1.1" => {
                let mut numbers = Reader::new(key_bytes).sequence()?;
                PublicKey::Rsa { modulus: numbers.big_number()?.to_vec() }
            }
            "1.2.840.10045.2.1" => PublicKey::Curve { curve: algorithm.oid()?, point: key_bytes.to_vec() },
            _ => PublicKey::Other(kind),
        };
        Ok(Certificate { der: whole.whole.to_vec(), issuer, serial, subject, not_before, not_after, key })
    }

    /// Whom the certificate names, as a reader is shown it.
    pub fn subject_shown(&self) -> String {
        friendly(&self.subject)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moments_and_seconds() {
        let epoch = Moment { year: 1970, month: 1, day: 1, hour: 0, minute: 0, second: 0 };
        assert_eq!(epoch.seconds(), 0);
        let moment = Moment { year: 2026, month: 12, day: 6, hour: 15, minute: 20, second: 53 };
        assert_eq!(moment.seconds(), 1_796_570_453);
        assert_eq!(Moment::of_seconds(1_796_570_453), moment);
        assert_eq!(moment.iso(), "2026-12-06T15:20:53+00:00");
        // Leap days, the end of a century that is no leap year, and a time before 1970.
        for (year, month, day) in [(2024, 2, 29), (2100, 3, 1), (2000, 2, 29), (1969, 12, 31), (1950, 1, 1), (2049, 12, 31), (9999, 12, 31)] {
            let moment = Moment { year, month, day, hour: 23, minute: 59, second: 59 };
            assert_eq!(Moment::of_seconds(moment.seconds()), moment);
        }
        assert_eq!(days(2100, 3, 1) - days(2100, 2, 28), 1, "2100 has no 29th of February");
        assert_eq!(days(2000, 3, 1) - days(2000, 2, 28), 2);
    }

    #[test]
    fn the_time_of_a_device_in_universal_time() {
        let at = |text: &str| Moment::of_pdf_date(text).map(|moment| moment.iso());
        assert_eq!(at("D:20261206205053+05'30'").as_deref(), Some("2026-12-06T15:20:53+00:00"));
        assert_eq!(at("D:20261206015053+05'30'").as_deref(), Some("2026-12-05T20:20:53+00:00"));
        assert_eq!(at("D:20261231230000-08'00'").as_deref(), Some("2027-01-01T07:00:00+00:00"));
        assert_eq!(at("D:20261206152053Z").as_deref(), Some("2026-12-06T15:20:53+00:00"));
        assert_eq!(at("D:20261206152053").as_deref(), Some("2026-12-06T15:20:53+00:00"));
        assert_eq!(at("2026-12-06"), None);
        assert_eq!(at("D:20261306152053Z"), None, "a thirteenth month");
        assert_eq!(at("D:20261206152053+0530"), None);
    }

    #[test]
    fn times_as_certificates_write_them() {
        let read = |tag: u8, text: &str| Moment::read(&mut Reader::new(&der::value(tag, text.as_bytes()))).map(|moment| moment.iso());
        assert_eq!(read(der::UTC_TIME, "261206152053Z").unwrap(), "2026-12-06T15:20:53+00:00");
        assert_eq!(read(der::UTC_TIME, "500101000000Z").unwrap(), "1950-01-01T00:00:00+00:00");
        assert_eq!(read(der::UTC_TIME, "491231235959Z").unwrap(), "2049-12-31T23:59:59+00:00");
        assert_eq!(read(der::UTC_TIME, "2612061520Z").unwrap(), "2026-12-06T15:20:00+00:00", "without seconds");
        assert_eq!(read(der::GENERALIZED_TIME, "20900101000000Z").unwrap(), "2090-01-01T00:00:00+00:00");
        assert_eq!(read(der::GENERALIZED_TIME, "20900101000000.5Z").unwrap(), "2090-01-01T00:00:00+00:00");
        assert!(read(der::UTC_TIME, "261206152053+0100").is_err(), "a certificate names universal time");
        assert!(read(der::UTC_TIME, "26120615Z").is_err());
        assert!(read(der::OCTET_STRING, "261206152053Z").is_err());
    }

    fn part(kind: &str, tag: u8, value: &[u8]) -> Vec<u8> {
        der::value(der::SET, &der::sequence(&[&der::oid(kind), &der::value(tag, value)]))
    }

    #[test]
    fn names_as_a_reader_is_shown_them() {
        // Country first, as most certificates have it.
        let name = der::sequence(&[&part("2.5.4.6", der::PRINTABLE_STRING, b"NO"), &part("2.5.4.10", der::UTF8_STRING, b"Paperloom QA"), &part("2.5.4.3", der::UTF8_STRING, b"Paperloom Test Signer")]);
        assert_eq!(friendly(&name), "Common Name: Paperloom Test Signer, Organization: Paperloom QA, Country: NO");
        // The other way round, a comma inside a part, a part twice, a part without a known name, and two ways of writing text.
        let wide: Vec<u8> = "Zoë".encode_utf16().flat_map(u16::to_be_bytes).collect();
        let name = der::sequence(&[
            &part("2.5.4.3", der::BMP_STRING, &wide),
            &part("2.5.4.11", der::UTF8_STRING, b"Sales"),
            &part("2.5.4.11", der::UTF8_STRING, b"Europe"),
            &part("2.5.4.10", der::T61_STRING, &[b'A', b',', b' ', 0xE9]),
            &part("1.2.3.4", der::IA5_STRING, b"x"),
            &part("2.5.4.6", der::PRINTABLE_STRING, b"NO"),
        ]);
        assert_eq!(friendly(&name), "Common Name: Zoë; Organizational Unit: Europe, Sales; Organization: A, é; 1.2.3.4: x; Country: NO");
        assert_eq!(friendly(&[0x30, 0x00]), "");
        assert_eq!(friendly(b"nothing of the kind"), "");
    }
}
