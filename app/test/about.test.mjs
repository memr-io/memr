import { test } from "node:test";
import assert from "node:assert/strict";

const { describeUpdates, upgradeSteps, manualImagesCommand, refreshComposeCommand } = await import("../src/lib/about.ts");

const view = (over = {}, up = {}) => ({
  current: "0.1.7", latest: "0.1.7", update_available: false, checked_at: 1000, check_error: null, auto: false,
  upgrader: { configured: true, available: true, busy: false, problem: null, last: null, ...up }, ...over,
});

test("up to date: says so and when it last looked, offers nothing", () => {
  const d = describeUpdates(view(), 1000 + 3 * 3600);
  assert.match(d.headline, /up to date \(0\.1\.7\)/);
  assert.equal(d.checked, "Last checked 3 hours ago.");
  assert.equal(d.canUpgrade, false);
  assert.equal(d.manual, false);
});

test("a newer version with a running updater offers the button", () => {
  const d = describeUpdates(view({ latest: "0.1.8", update_available: true }), 1010);
  assert.match(d.headline, /Version 0\.1\.8 is available \(you have 0\.1\.7\)/);
  assert.equal(d.canUpgrade, true);
  assert.equal(d.manual, false);
});

test("a newer version with no updater gives the commands and says why", () => {
  const gone = describeUpdates(view({ latest: "0.1.8", update_available: true }, { available: false }), 1010);
  assert.equal(gone.canUpgrade, false);
  assert.equal(gone.manual, true);
  assert.match(gone.noUpdater, /not running/);
  const none = describeUpdates(view({ latest: "0.1.8", update_available: true }, { available: false, configured: false }), 1010);
  assert.match(none.noUpdater, /no updater/);
  const broken = describeUpdates(view({ latest: "0.1.8", update_available: true }, { available: false, problem: "cannot reach the Docker socket" }), 1010);
  assert.match(broken.noUpdater, /cannot reach the Docker socket/);
});

test("while an upgrade runs there is no button and no commands", () => {
  const d = describeUpdates(view({ latest: "0.1.8", update_available: true }, { busy: true }), 1010);
  assert.match(d.headline, /Upgrading to 0\.1\.8/);
  assert.equal(d.canUpgrade, false);
  assert.equal(d.manual, false);
  assert.equal(d.busy, true);
});

test("a failed or rolled back try at the newest version is reported, an old one is not", () => {
  const last = (result, version) => ({ result, version, message: "Version 0.1.8 did not start healthy.", at: 1005 });
  const failed = describeUpdates(view({ latest: "0.1.8", update_available: true }, { last: last("rolled_back", "0.1.8") }), 1010);
  assert.match(failed.failure, /went back/);
  const old = describeUpdates(view({ latest: "0.1.9", update_available: true }, { last: last("failed", "0.1.8") }), 1010);
  assert.equal(old.failure, "");
  const done = describeUpdates(view({}, { last: last("done", "0.1.7") }), 1010);
  assert.equal(done.failure, "");
});

test("a registry that cannot be reached is reported, before and after a first answer", () => {
  const first = describeUpdates(view({ latest: null, checked_at: null, check_error: "Couldn't reach the registry: timed out" }), 1010);
  assert.match(first.headline, /Couldn't reach the registry/);
  const later = describeUpdates(view({ check_error: "Couldn't reach the registry: timed out" }), 1010);
  assert.match(later.headline, /up to date/);
  assert.match(later.problem, /Couldn't reach/);
  assert.match(describeUpdates(view({ latest: null, checked_at: null }), 1010).headline, /Looking/);
});

test("the database image or the updater behind the service: says which, and offers the button", () => {
  const behind = view({ stack_behind: true, versions: { service: "0.1.15", updater: "0.1.13", database: "0.1.13" } }, {});
  behind.current = "0.1.15"; behind.latest = "0.1.15";
  const d = describeUpdates(behind, 1010);
  assert.match(d.headline, /up to date \(0\.1\.15\), but the updater \(0\.1\.13\) and the database image \(0\.1\.13\) still run an older version/);
  assert.equal(d.canUpgrade, true);
  assert.match(d.versions, /Service 0\.1\.15, database image 0\.1\.13, updater 0\.1\.13/);
  const one = view({ stack_behind: true, versions: { service: "0.1.15", updater: "0.1.13", database: "0.1.15" } });
  one.current = "0.1.15"; one.latest = "0.1.15";
  assert.match(describeUpdates(one, 1010).headline, /the updater \(0\.1\.13\) still runs an older/);
  // the last catch-up that failed is reported, for the version the service runs
  const failed = view({ stack_behind: true, versions: { service: "0.1.15", updater: "0.1.13", database: "0.1.15" } },
    { last: { result: "failed", version: "0.1.15", message: "could not hand over", at: 1005 } });
  failed.current = "0.1.15"; failed.latest = "0.1.15";
  assert.match(describeUpdates(failed, 1010).failure, /did not work: could not hand over/);
  // everything on one version: nothing to offer
  const ok = view({ stack_behind: false });
  assert.equal(describeUpdates(ok, 1010).canUpgrade, false);
});

test("an old updater that could not catch the install up: say how to do it once by hand", () => {
  const v = view({ stack_behind: true, versions: { service: "0.1.16", updater: "0.1.13", database: "0.1.13" } },
    { last: { result: "failed", version: "0.1.16", message: "Version 0.1.16 is not newer than the running 0.1.16.", at: 1005 } });
  v.current = "0.1.16"; v.latest = "0.1.16";
  assert.match(describeUpdates(v, 1010).byHand, /MEMR_VERSION=0\.1\.16/);
  v.upgrader.last = null;
  assert.equal(describeUpdates(v, 1010).byHand, "");
});

test("upgrade steps: earlier ones done, the current one running, later ones to come", () => {
  const states = (stage) => upgradeSteps(stage).map((s) => s.state);
  assert.deepEqual(states("installing"), ["active", "todo", "todo"]);
  assert.deepEqual(states("restarting"), ["done", "active", "todo"]);
  assert.deepEqual(states("reloading"), ["done", "done", "active"]);
  assert.match(upgradeSteps("installing")[0].label, /signature/);
});

test("the hand upgrade moves a pinned version to the newest one first, and takes only a plain version", () => {
  assert.equal(
    manualImagesCommand("0.1.26"),
    "sed -i.bak -E 's/^(MEMR_(APP_)?VERSION)=.*/\\1=0.1.26/' .env && docker compose pull && docker compose up -d",
  );
  assert.equal(manualImagesCommand(null), "docker compose pull && docker compose up -d");
  assert.equal(manualImagesCommand("0.1.26'; rm -rf ~; '"), "docker compose pull && docker compose up -d");
});

test("a compose file from an older version: says what it lacks and how to replace it", () => {
  assert.equal(describeUpdates(view(), 1010).composeOld, "");
  assert.match(describeUpdates(view({}, { compose_missing: "SSL_CERT_DIR" }), 1010).composeOld, /older version.*doesn't have: SSL_CERT_DIR/);
  assert.match(refreshComposeCommand("0.3.9"), /^cp compose\.yaml compose\.yaml\.bak && docker run --rm ghcr\.io\/memr-io\/memrd:0\.3\.9 compose > compose\.new/);
  assert.doesNotMatch(refreshComposeCommand("0.3.9; rm -rf ~"), /rm -rf/);
});
