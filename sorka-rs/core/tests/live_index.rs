//! Search and Sync pick up file changes on their own.
use sorka_core::hub::Hub;
use sorka_core::search::{Root, SearchIndex};
use std::time::Duration;

async fn wait_for(idx: &SearchIndex, q: &str, n: u64) -> bool {
    for _ in 0..40 {
        if idx.search(q, None, 10)["total"].as_u64() == Some(n) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    false
}

#[tokio::test(flavor = "multi_thread")]
async fn search_sees_new_and_deleted_files() {
    let dir = std::env::temp_dir().join(format!("sorka-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("first.md"), "irrigation pump").unwrap();
    let hub = Hub::new(dir.join("state.json"));
    let idx = SearchIndex::new(
        vec![Root {
            label: "T".into(),
            path: dir.join(""),
        }],
        hub,
    );
    idx.set_enabled(true);
    assert!(wait_for(&idx, "irrigation", 1).await, "initial index");
    std::fs::write(dir.join("second.txt"), "irrigation schedule").unwrap();
    assert!(
        wait_for(&idx, "irrigation", 2).await,
        "new file picked up by the watcher"
    );
    std::fs::remove_file(dir.join("first.md")).unwrap();
    assert!(
        wait_for(&idx, "irrigation", 1).await,
        "deleted file dropped"
    );
    let _ = std::fs::remove_dir_all(&dir);
}
