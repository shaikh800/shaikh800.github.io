// One-way, owner-account import for Semester Resources / Semester 4.
// Paste this whole file into the owner's Google Apps Script project, then run
// installSemester4SourceMirror() once and authorize Google Drive access.
//
// Shared source -> My Drive/Semester Resources/Semester 4 -> mdshaikh.me
// It never writes to or deletes from the shared source, and it never overwrites
// an already-copied file in the owner's Drive.

const SEMESTER4_SOURCE_FOLDER_ID_ = '1rarewxSCGnV92n5c6ZYuzElwLX95ShRZ';
const SEMESTER4_ROOT_NAME_ = 'Semester Resources';
const SEMESTER4_TARGET_NAME_ = 'Semester 4';
const SEMESTER4_STATE_KEY_ = 'semester4_source_mirror_state_v1';
const SEMESTER4_FILES_PER_RUN_ = 35;

function installSemester4SourceMirror() {
  ScriptApp.getProjectTriggers()
    .filter(function (trigger) { return trigger.getHandlerFunction() === 'syncSemester4Source'; })
    .forEach(function (trigger) { ScriptApp.deleteTrigger(trigger); });
  ScriptApp.newTrigger('syncSemester4Source').timeBased().everyMinutes(15).create();
  return syncSemester4Source();
}

function syncSemester4Source() {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const root = semester4FindRoot_();
    const targetRoot = semester4FindOrCreateFolder_(root, SEMESTER4_TARGET_NAME_);
    const props = PropertiesService.getScriptProperties();
    const state = semester4ReadState_(props);
    const report = { copied: 0, existing: 0, folders: 0, pending: 0, errors: [] };

    // A queue means large source folders are copied over multiple 15-minute
    // runs without reaching Apps Script's execution-time limit.
    if (!state.folders.length && !state.files.length) {
      state.folders.push({ sourceId: SEMESTER4_SOURCE_FOLDER_ID_, targetId: targetRoot.getId() });
    }
    let foldersScanned = 0;
    while (state.folders.length && foldersScanned < 12) {
      const current = state.folders.shift();
      const sourceFolder = DriveApp.getFolderById(current.sourceId);
      const targetFolder = DriveApp.getFolderById(current.targetId);
      const folders = sourceFolder.getFolders();
      while (folders.hasNext()) {
        const sourceChild = folders.next();
        const key = 'd:' + sourceChild.getId();
        let targetChild = semester4MappedFolder_(state, key);
        if (!targetChild) {
          targetChild = targetFolder.createFolder(sourceChild.getName());
          state.map[key] = targetChild.getId();
          report.folders++;
        }
        state.folders.push({ sourceId: sourceChild.getId(), targetId: targetChild.getId() });
      }
      const files = sourceFolder.getFiles();
      while (files.hasNext()) {
        const sourceFile = files.next();
        const key = 'f:' + sourceFile.getId();
        if (state.map[key]) report.existing++;
        else state.files.push({ sourceId: sourceFile.getId(), targetId: targetFolder.getId(), name: sourceFile.getName() });
      }
      foldersScanned++;
    }
    while (state.files.length && report.copied < SEMESTER4_FILES_PER_RUN_) {
      const next = state.files.shift();
      const key = 'f:' + next.sourceId;
      if (state.map[key]) { report.existing++; continue; }
      try {
        const copy = DriveApp.getFileById(next.sourceId).makeCopy(next.name, DriveApp.getFolderById(next.targetId));
        state.map[key] = copy.getId();
        report.copied++;
      } catch (error) {
        report.errors.push(next.name + ': ' + error.message);
      }
    }
    report.pending = state.folders.length + state.files.length;
    props.setProperty(SEMESTER4_STATE_KEY_, JSON.stringify(state));
    console.log(JSON.stringify(report));
    return report;
  } finally {
    lock.releaseLock();
  }
}

function semester4FindRoot_() {
  const roots = DriveApp.getRootFolder().getFoldersByName(SEMESTER4_ROOT_NAME_);
  if (!roots.hasNext()) throw new Error('My Drive-এ "Semester Resources" folder পাওয়া যায়নি।');
  return roots.next();
}
function semester4FindOrCreateFolder_(parent, name) {
  const matches = parent.getFoldersByName(name);
  return matches.hasNext() ? matches.next() : parent.createFolder(name);
}
function semester4MappedFolder_(state, key) {
  const id = state.map[key];
  if (!id) return null;
  try { return DriveApp.getFolderById(id); }
  catch (_) { delete state.map[key]; return null; }
}
function semester4ReadState_(props) {
  try {
    const state = JSON.parse(props.getProperty(SEMESTER4_STATE_KEY_) || '');
    if (state && state.map && Array.isArray(state.folders) && Array.isArray(state.files)) return state;
  } catch (_) {}
  return { map: {}, folders: [], files: [] };
}
