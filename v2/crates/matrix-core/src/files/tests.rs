use super::*;
use std::os::unix::fs::symlink;

#[test]
fn remote_home_is_bounded_even_for_symlinks_and_hardlinks() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let secret = outside.path().join("outside");
    fs::write(&secret, b"untouched").unwrap();
    symlink(outside.path(), root.path().join("escape")).unwrap();
    symlink(&secret, root.path().join("alias")).unwrap();
    fs::hard_link(&secret, root.path().join("linked")).unwrap();
    symlink(outside.path(), root.path().join(".Trash")).unwrap();
    for path in [
        "~/escape/outside",
        "~/../outside",
        "~/alias",
        "~/linked",
        secret.to_str().unwrap(),
    ] {
        assert!(run(root.path(), "download", json!({"path":path})).is_err());
    }
    for (method, params) in [
        (
            "create",
            json!({"folder":"~/escape","name":"oops","kind":"folder"}),
        ),
        (
            "create",
            json!({"folder":"~","name":"../oops","kind":"file"}),
        ),
        (
            "upload",
            json!({"folder":"~/escape","name":"oops","bytes":"01"}),
        ),
        ("rename", json!({"path":"~/escape/outside","name":"oops"})),
        ("trash", json!({"paths":["~/alias"]})),
        ("trash", json!({"paths":["~"]})),
        (
            "transfer",
            json!({"folder":"~/escape","paths":["~/alias"],"mode":"move"}),
        ),
    ] {
        assert!(run(root.path(), method, params).is_err())
    }
    assert!(!outside.path().join("oops").exists());
    assert_eq!(fs::read(secret).unwrap(), b"untouched");
}

#[test]
fn browse_create_edit_then_recover_from_trash() {
    let root = tempfile::tempdir().unwrap();
    let call = |method, params| run(root.path(), method, params).unwrap();
    for name in ["work", "docs", ".hidden"] {
        call("create", json!({"folder":"~","name":name,"kind":"folder"}));
    }
    let page = call("list", json!({"path":"~","limit":1}));
    assert_eq!(page["total"], 2);
    assert_eq!(page["entries"][0]["name"], "docs");
    let last = call(
        "list",
        json!({"path":root.path(),"cursor":page["nextCursor"]}),
    );
    assert_eq!(last["entries"][0]["path"], "~/work");
    assert!(last["nextCursor"].is_null());
    assert_eq!(call("list", json!({"path":"~","hidden":true}))["total"], 3);
    call(
        "upload",
        json!({"folder":"~/work","name":"a.txt","bytes":"6162"}),
    );
    let path = "~/work/a.txt";
    let read = call("read", json!({"path":path}));
    let patch = json!({"path":path,"expected":read["version"],"bytes":"6364"});
    call("write", patch.clone());
    assert_eq!(
        code(run(root.path(), "write", patch).unwrap_err()),
        "conflict"
    );
    assert_eq!(call("download", json!({"path":path}))["bytes"], "6364");
    call("duplicate", json!({"path":"~/work"}));
    call("rename", json!({"path":path,"name":"b.txt"}));
    call(
        "transfer",
        json!({"paths":["~/work/b.txt"],"mode":"move","folder":"~/docs"}),
    );
    call("trash", json!({"paths":["~/docs/b.txt"]}));
    assert_eq!(fs::read(root.path().join(".Trash/b.txt")).unwrap(), b"cd");
    assert_eq!(
        fs::read(root.path().join("work copy/a.txt")).unwrap(),
        b"cd"
    );
}

#[test]
fn excessive_sizes_and_overwrites_fail_closed() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("large"), vec![1; 512 * 1024]).unwrap();
    fs::write(root.path().join("small"), "data").unwrap();
    for (method, params, expected) in [
        ("download", json!({"path":"~/large"}), "too-large"),
        (
            "upload",
            json!({"folder":"~","name":"x","bytes":"00".repeat(512*1024)}),
            "too-large",
        ),
        ("list", json!({"path":"~","limit":5001}), "invalid"),
        ("list", json!({"path":"~","cursor":"-1"}), "invalid"),
        ("rename", json!({"path":"~/large","name":"small"}), "exists"),
    ] {
        assert_eq!(
            code(run(root.path(), method, params).unwrap_err()),
            expected
        )
    }
    assert_eq!(fs::read(root.path().join("small")).unwrap(), b"data");
}
