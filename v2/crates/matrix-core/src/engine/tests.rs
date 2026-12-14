use super::*;

#[test]
fn restart_limit_backs_off_then_expires() {
    let mut attempts = Attempts::default();
    let now = Instant::now();
    for delay in [0, 100, 500] {
        assert_eq!(attempts.next(now), Some(Duration::from_millis(delay)));
    }
    assert_eq!(attempts.next(now), None);
    assert_eq!(
        attempts.next(now + Duration::from_secs(300)),
        Some(Duration::ZERO)
    );
    assert!(!older("0.1.24", "0.1.23"));
    assert!(!older("0.0.19", "0.1.23"));
}

#[test]
fn rejects_changed_download() {
    let path = tempfile::tempdir().unwrap();
    let pins = pin::load().unwrap();
    let target = pins.target().unwrap();
    let binary = path.path().join(&target.binary_sha256);
    std::fs::write(&binary, b"unexpected").unwrap();
    assert!(target.fetch(path.path(), &pins.name).is_err());
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[tokio::test]
async fn pin_upgrade_adopts_the_same_running_sleep() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().to_owned();
    let run = state.join("run");
    files::private_dir(&run).unwrap();
    let paths = Paths {
        home: state.clone(),
        socket: run.join("core.sock"),
        state,
        run,
    };
    let pins = pin::load().unwrap();
    let cache = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/engine");
    let old = pins.previous.fetch(&cache, &pins.name).unwrap();
    let new = pins.target().unwrap().fetch(&cache, &pins.name).unwrap();
    start(&paths, &old).await.unwrap();
    let socket = socket(&paths).unwrap();
    let result = async {
        let (mut stream, hello) = wire::connect(&socket).await?;
        assert_eq!(hello["version"], "0.1.19");
        let run = wire::call(
            &mut stream,
            "terminal.run",
            json!({"argv":["/bin/sleep","30"],"no_parent":true}),
        )
        .await?;
        let terminal = &run;
        let mut next = ensure_with(&paths, move |_| Ok(new)).await?;
        let adopted = wire::call(
            &mut next,
            "terminal.get",
            json!({"terminal":terminal["address"]}),
        )
        .await?;
        Ok::<_, Error>((terminal.clone(), adopted))
    }
    .await;
    if let Ok((mut stream, _)) = wire::connect(&socket).await {
        let _ = wire::call(&mut stream, "server.stop", json!({})).await;
    }
    let (before, after) = result.unwrap();
    assert!(before["pid"].is_number(), "{before}");
    assert_eq!(before["pid"], after["pid"], "{after}");
    assert_eq!(after["state"], "live");
}
