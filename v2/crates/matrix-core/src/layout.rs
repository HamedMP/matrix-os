use crate::{Error, Paths, Result, files, link::contracts::id};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::{ErrorKind, Read},
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::Path,
};

const MAX_REVISION: u64 = (1 << 53) - 1;
const MAX_BYTES: u64 = 64 * 1024;

#[derive(Debug, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Place {
    Computer { computer_id: String },
    Project { project_id: String },
    Space { space_id: String },
    Settings {},
    Projects {},
    Spaces {},
    NewProject {},
    NewSpace {},
}
impl Place {
    fn valid(&self) -> bool {
        match self {
            Self::Computer { computer_id } => id(computer_id, "cmp_"),
            Self::Project { project_id } => id(project_id, "prj_"),
            Self::Space { space_id } => id(space_id, "spc_"),
            _ => true,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Layout {
    version: u8,
    revision: u64,
    places: Vec<Place>,
}
impl Layout {
    fn valid(&self) -> bool {
        self.version == 1
            && self.revision <= MAX_REVISION
            && self.places.len() <= 64
            && self.places.iter().all(Place::valid)
    }
    fn empty() -> Self {
        Self {
            version: 1,
            revision: 0,
            places: Vec::new(),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Write {
    layout: Layout,
    base_revision: u64,
}

fn read(path: &Path) -> Result<Layout> {
    let file = match fs::OpenOptions::new()
        .read(true)
        .custom_flags(nix::libc::O_NOFOLLOW | nix::libc::O_NONBLOCK)
        .open(path)
    {
        Ok(f) => f,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Layout::empty()),
        Err(e) => return Err(e.into()),
    };
    let meta = file.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 || meta.uid() != crate::wire::uid() {
        return Err(Error::Invalid("unsafe layout path"));
    }
    if meta.mode() & 0o077 != 0 {
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 <= MAX_BYTES
        && let Ok(layout) = serde_json::from_slice::<Layout>(&bytes)
        && layout.valid()
    {
        return Ok(layout);
    }
    let backup = path.with_file_name(format!("layout.invalid-{:016x}.json", getrandom::u64()?));
    fs::rename(path, backup)?;
    let layout = Layout::empty();
    files::atomic(path, &serde_json::to_vec_pretty(&layout)?, 0o600, false)?;
    Ok(layout)
}

fn store(paths: &Paths, write: Option<Write>) -> Result<Layout> {
    let lock = files::private_file(&paths.run.join("layout.lock"), true)?;
    lock.lock()?;
    let path = paths.home.join("layout.json");
    let current = read(&path)?;
    let Some(Write {
        mut layout,
        base_revision,
    }) = write
    else {
        return Ok(current);
    };
    if !layout.valid() || base_revision > MAX_REVISION {
        return Err(Error::Params);
    }
    if current.revision != base_revision || current.revision == MAX_REVISION {
        return Err(Error::Conflict);
    }
    layout.revision = current.revision + 1;
    files::atomic(
        &paths.state.join("layout.previous.json"),
        &serde_json::to_vec_pretty(&current)?,
        0o600,
        false,
    )?;
    files::atomic(&path, &serde_json::to_vec_pretty(&layout)?, 0o600, false)?;
    Ok(layout)
}

pub async fn rpc(paths: Paths, method: &str, params: Value) -> Result<Value> {
    let write = if method == "layout.write" {
        Some(serde_json::from_value(params).map_err(|_| Error::Params)?)
    } else {
        None
    };
    let layout = tokio::task::spawn_blocking(move || store(&paths, write)).await??;
    Ok(serde_json::to_value(layout)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{sync::Barrier, thread};

    fn fixture() -> Layout {
        serde_json::from_str(include_str!("../fixtures/LayoutV1.json")).unwrap()
    }
    fn profile(home: &Path) -> Paths {
        let state = home.join(".core");
        let run = state.join("run");
        files::private_dir(&run).unwrap();
        Paths {
            state,
            socket: run.join("core.sock"),
            run,
            home: home.into(),
        }
    }

    #[test]
    fn one_writer_wins_and_readers_keep_the_old_inode() {
        let dir = tempfile::tempdir().unwrap();
        let paths = profile(dir.path());
        let path = paths.home.join("layout.json");
        let initial =
            serde_json::from_str::<Value>(include_str!("../fixtures/LayoutV1.json")).unwrap();
        fs::write(&path, serde_json::to_vec(&initial).unwrap()).unwrap();
        let old = fs::File::open(&path).unwrap();
        let barrier = Barrier::new(2);
        thread::scope(|s| {
            let update = || {
                barrier.wait();
                store(
                    &paths,
                    Some(Write {
                        layout: fixture(),
                        base_revision: 0,
                    }),
                )
            };
            let a = s.spawn(update);
            let b = update();
            let results = [a.join().unwrap(), b];
            assert_eq!(
                results
                    .iter()
                    .filter(|r| matches!(r, Err(Error::Conflict)))
                    .count(),
                1
            );
            assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        });
        assert_eq!(serde_json::from_reader::<_, Value>(old).unwrap(), initial);
        assert_eq!(serde_json::to_value(fixture()).unwrap(), initial);
        assert_eq!(read(&path).unwrap().revision, 1);
        assert_eq!(path.metadata().unwrap().mode() & 0o777, 0o600);
    }

    #[test]
    fn corrupt_or_wrong_contract_is_preserved_and_replaced_with_safe_layout() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("layout.json");
        for bad in [
            "{".to_string(),
            "x".repeat(65537),
            json!({"version":1,"revision":0,"places":[{"kind":"project","projectId":"cmp_abc"}]})
                .to_string(),
        ] {
            fs::write(&path, &bad).unwrap();
            assert!(read(&path).unwrap().places.is_empty());
            assert_eq!(read(&path).unwrap().revision, 0);
            assert!(dir.path().read_dir().unwrap().flatten().any(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("layout.invalid-")
                    && fs::read(e.path()).unwrap() == bad.as_bytes()
            }));
        }
    }
}
