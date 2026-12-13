use serde::Serialize;
use std::collections::{HashSet, VecDeque};
use std::io::{self, Read};
use std::sync::Mutex;

pub const PAYLOAD_LIMIT: usize = 1024 * 1024;
pub const ROW_LIMIT: usize = 512;
pub const MAX_INDEX: u64 = (1 << 53) - 1;

#[derive(Serialize, Eq, PartialEq, Hash)]
pub struct Name {
    instance: Vec<String>,
    member: String,
}

#[derive(Serialize)]
pub struct Names {
    signals: Vec<Name>,
    states: Vec<Name>,
}

impl Names {
    fn read(input: &mut impl Read) -> io::Result<Self> {
        let mut header = [0; 12];
        input.read_exact(&mut header)?;
        if &header[..8] != b"RTSYMOB\x01" {
            return Err(invalid("unrecognized native observation header"));
        }
        let size = u32::from_le_bytes(header[8..].try_into().unwrap()) as usize;
        if !(8..=PAYLOAD_LIMIT).contains(&size) {
            return Err(invalid("native observation metadata size is out of range"));
        }
        let mut metadata = vec![0; size];
        input.read_exact(&mut metadata)?;
        let mut metadata = metadata.as_slice();
        let signal_count = read_size(&mut metadata)?;
        let state_count = read_size(&mut metadata)?;
        let count = signal_count
            .checked_add(state_count)
            .filter(|count| *count <= metadata.len() / 8 && *count <= (PAYLOAD_LIMIT - 16) / 8)
            .ok_or_else(|| invalid("native observation metadata count is out of range"))?;
        let mut names = (0..count)
            .map(|_| read_name(&mut metadata))
            .collect::<io::Result<Vec<_>>>()?;
        let states = names.split_off(signal_count);
        if !metadata.is_empty() || !unique(&names) || !unique(&states) {
            return Err(invalid(
                "unexpected data or duplicate names in native observation metadata",
            ));
        }
        Ok(Self {
            signals: names,
            states,
        })
    }

    fn row_size(&self) -> usize {
        16 + 8 * (self.signals.len() + self.states.len())
    }
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn read_size(input: &mut &[u8]) -> io::Result<usize> {
    let mut bytes = [0; 4];
    input.read_exact(&mut bytes)?;
    Ok(u32::from_le_bytes(bytes) as usize)
}

fn read_string(input: &mut &[u8]) -> io::Result<String> {
    let size = read_size(input)?;
    if size > input.len() {
        return Err(invalid("truncated native observation name"));
    }
    let (bytes, rest) = input.split_at(size);
    *input = rest;
    String::from_utf8(bytes.to_vec()).map_err(|_| invalid("native observation name is not UTF-8"))
}

fn read_name(input: &mut &[u8]) -> io::Result<Name> {
    let depth = read_size(input)?;
    if depth > 1024 || depth >= input.len() / 4 {
        return Err(invalid("native observation name depth is out of range"));
    }
    let instance = (0..depth)
        .map(|_| read_string(input))
        .collect::<io::Result<_>>()?;
    Ok(Name {
        instance,
        member: read_string(input)?,
    })
}

fn unique(names: &[Name]) -> bool {
    let mut seen = HashSet::new();
    names.iter().all(|name| seen.insert(name))
}

#[derive(Default)]
pub struct Feed {
    names: Option<Names>,
    ended: bool,
    rows: VecDeque<Vec<u8>>,
}

impl Feed {
    pub fn status(&self) -> &'static str {
        if self.ended {
            "ended"
        } else if self.names.is_some() {
            "live"
        } else {
            "waiting"
        }
    }

    pub fn metadata(&self, control: bool) -> Vec<u8> {
        #[derive(Serialize)]
        struct Metadata<'a> {
            status: &'static str,
            names: Option<&'a Names>,
            #[serde(skip_serializing_if = "std::ops::Not::not")]
            control: bool,
        }
        serde_json::to_vec(&Metadata {
            status: self.status(),
            names: self.names.as_ref(),
            control,
        })
        .expect("native names are JSON strings")
    }

    pub fn samples(&self, after: Option<u64>) -> Vec<u8> {
        self.rows
            .iter()
            .filter(|row| after.is_none_or(|after| row_index(row) > after))
            .flatten()
            .copied()
            .collect()
    }

    fn push(&mut self, row: Vec<u8>) -> io::Result<()> {
        let index = row_index(&row);
        let time = read_float(&row[8..16]);
        if index > MAX_INDEX
            || self.rows.back().map_or(index != 0, |previous| {
                index <= row_index(previous) || time <= read_float(&previous[8..16])
            })
            || row[8..]
                .as_chunks::<8>()
                .0
                .iter()
                .any(|bytes| !read_float(bytes).is_finite())
        {
            return Err(invalid("invalid native observation index, time or value"));
        }
        let limit = ROW_LIMIT.min(PAYLOAD_LIMIT / row.len());
        if self.rows.len() == limit {
            self.rows.pop_front();
        }
        self.rows.push_back(row);
        Ok(())
    }
}

fn row_index(row: &[u8]) -> u64 {
    u64::from_le_bytes(row[..8].try_into().unwrap())
}

fn read_float(bytes: &[u8]) -> f64 {
    f64::from_le_bytes(bytes.try_into().unwrap())
}

pub fn receive(mut input: impl Read, feed: &Mutex<Feed>) -> io::Result<()> {
    let result = read_feed(&mut input, feed);
    feed.lock().unwrap().ended = true;
    result
}

fn read_feed(input: &mut impl Read, feed: &Mutex<Feed>) -> io::Result<()> {
    let names = Names::read(input)?;
    let row_size = names.row_size();
    feed.lock().unwrap().names = Some(names);

    loop {
        // Read the first byte separately so a clean EOF differs from a partial
        // row. An incomplete row must never replace the last accepted row.
        let mut first = [0];
        match input.read(&mut first) {
            Ok(0) => return Ok(()),
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
        let mut row = vec![0; row_size];
        row[0] = first[0];
        input.read_exact(&mut row[1..])?;
        feed.lock().unwrap().push(row)?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(names: &[(&[&str], &str)], states: usize) -> Vec<u8> {
        fn write_size(bytes: &mut Vec<u8>, size: usize) {
            bytes.extend_from_slice(&(size as u32).to_le_bytes());
        }

        let mut metadata = Vec::new();
        write_size(&mut metadata, names.len() - states);
        write_size(&mut metadata, states);
        for (path, member) in names {
            write_size(&mut metadata, path.len());
            for part in path.iter().chain(std::iter::once(member)) {
                write_size(&mut metadata, part.len());
                metadata.extend_from_slice(part.as_bytes());
            }
        }
        let mut packet = b"RTSYMOB\x01".to_vec();
        write_size(&mut packet, metadata.len());
        packet.extend(metadata);
        packet
    }

    fn boundary(index: u64, columns: usize) -> Vec<u8> {
        let mut bytes = index.to_le_bytes().to_vec();
        for _ in 0..=columns {
            bytes.extend_from_slice(&(index as f64 / 8.0).to_le_bytes());
        }
        bytes
    }

    #[test]
    fn accepts_exact_names_and_gaps_and_retains_complete_boundaries_at_eof() {
        let names = [
            (&["\u{feff}x\0", "y / z"][..], "u[1]"),
            (&["\u{feff}x\0", "y / z"][..], "u[1]"),
        ];
        let mut packet = header(&names, 1);
        let expected = [boundary(0, 2), boundary(4, 2)];
        packet.extend(expected.concat());
        packet.extend_from_slice(&boundary(6, 2)[..20]);
        let feed = Mutex::new(Feed::default());
        assert_eq!(
            receive(packet.as_slice(), &feed).unwrap_err().kind(),
            io::ErrorKind::UnexpectedEof
        );
        let feed = feed.into_inner().unwrap();
        assert_eq!(feed.status(), "ended");
        assert_eq!(feed.samples(None), expected.concat());
        assert_eq!(feed.samples(Some(0)), expected[1]);
        assert!(feed.samples(Some(4)).is_empty());
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&feed.metadata(false)).unwrap(),
            serde_json::json!({
                "status": "ended",
                "names": {
                    "signals": [{"instance":["\u{feff}x\0", "y / z"], "member":"u[1]"}],
                    "states": [{"instance":["\u{feff}x\0", "y / z"], "member":"u[1]"}]
                }
            })
        );
    }

    #[test]
    fn enforces_row_and_byte_limits_independently() {
        for columns in [0, 4095] {
            let members: Vec<_> = (0..columns)
                .map(|index| format!("signal {index}"))
                .collect();
            let names: Vec<_> = members
                .iter()
                .map(|name| (&[][..], name.as_str()))
                .collect();
            let mut packet = header(&names, 0);
            for index in 0..600 {
                packet.extend(boundary(index, columns));
            }
            let feed = Mutex::new(Feed::default());
            receive(packet.as_slice(), &feed).unwrap();
            let feed = feed.into_inner().unwrap();
            let row_size = 16 + 8 * columns;
            let expected_count = if columns == 0 { 512 } else { 31 };
            let retained = feed.samples(None);
            assert_eq!(retained.len(), expected_count * row_size);
            assert_eq!(row_index(&retained), 600 - expected_count as u64);
            assert_eq!(row_index(&retained[retained.len() - row_size..]), 599);
        }
    }

    #[test]
    fn rejects_invalid_metadata_and_boundaries_without_replacing_the_last_row() {
        let mut oversize = b"RTSYMOB\x01".to_vec();
        oversize.extend_from_slice(&u32::MAX.to_le_bytes());
        let mut invalid_utf8 = header(&[(&[], "x")], 0);
        *invalid_utf8.last_mut().unwrap() = 0xff;
        for packet in [oversize, invalid_utf8, header(&[(&[], "x"), (&[], "x")], 0)] {
            let feed = Mutex::new(Feed::default());
            assert_eq!(
                receive(packet.as_slice(), &feed).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
            let feed = feed.into_inner().unwrap();
            assert!(feed.names.is_none());
            assert!(feed.samples(None).is_empty());
        }

        let mut nonfinite = boundary(1, 1);
        nonfinite[16..].copy_from_slice(&f64::INFINITY.to_le_bytes());
        for row in [boundary(0, 1), boundary(MAX_INDEX + 1, 1), nonfinite] {
            let mut packet = header(&[(&[], "x")], 0);
            let accepted = boundary(0, 1);
            packet.extend_from_slice(&accepted);
            packet.extend(row);
            let feed = Mutex::new(Feed::default());
            assert_eq!(
                receive(packet.as_slice(), &feed).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
            assert_eq!(feed.into_inner().unwrap().samples(None), accepted);
        }
    }
}
