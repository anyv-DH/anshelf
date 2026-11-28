/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const JSZip = require('jszip');
const { localURI } = require('../plugin/queue.cjs');

const assetId = '2be91289-98ae-4d38-9e6b-449f065890d6';

async function prepare() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'anshelf-animate-audio-'));
  const assets = path.join(root, 'assets');
  await fs.mkdir(assets);
  const probeId = 'audio-check-Probe1';
  await fs.mkdir(path.join(root, 'bridge', probeId), { recursive: true });
  const rate = 22050, wav = Buffer.alloc(44 + rate * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(rate * 2, 40);
  for (let i = 0; i < rate; i++) wav.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 2400), 44 + i * 2);
  const wave = path.join(assets, createHash('sha256').update(wav).digest('hex') + '.wav');
  await fs.writeFile(wave, wav);
  let sound = wave;
  if (process.argv.includes('--mp3')) {
    const temporary = path.join(root, 'test.mp3');
    execFileSync(process.env.ANSHELF_TEST_FFMPEG || 'ffmpeg', ['-v', 'error', '-i', wave, '-codec:a', 'libmp3lame', '-q:a', '4', temporary], { windowsHide: true });
    const bytes = await fs.readFile(temporary);
    sound = path.join(assets, createHash('sha256').update(bytes).digest('hex') + '.mp3');
    await fs.rename(temporary, sound);
  }
  const format = path.extname(sound);
  const collisionName = '同名 音效' + format;
  const assetFolder = path.join(assets, assetId);
  await fs.mkdir(assetFolder);
  const selectedSound = path.join(assetFolder, collisionName), oldSound = path.join(root, collisionName);
  await fs.copyFile(sound, selectedSound);
  const quarter = Buffer.from(wav.subarray(0, 44 + Math.floor(rate / 4) * 2));
  quarter.writeUInt32LE(quarter.length - 8, 4); quarter.writeUInt32LE(quarter.length - 44, 40);
  if (format === '.wav') await fs.writeFile(oldSound, quarter);
  else {
    const shortWav = path.join(root, 'short.wav');
    await fs.writeFile(shortWav, quarter);
    execFileSync(process.env.ANSHELF_TEST_FFMPEG || 'ffmpeg', ['-v', 'error', '-i', shortWav, '-codec:a', 'libmp3lame', '-q:a', '4', oldSound], { windowsHide: true });
  }
  const collisionRequest = JSON.stringify({ sourceURI: localURI(selectedSound), audioCheck: probeId });
  const documentURI = localURI(path.join(root, 'collision.fla'));
  const baseline = process.env.ANSHELF_AUDIO_PROBE_BASELINE;
  const entry = localURI(path.resolve(__dirname, '../plugin/insert-whole.jsfl'));
  const script = path.join(root, 'probe.jsfl'), resultPath = path.join(root, 'result.json');
  const request = JSON.stringify({ sourceURI: localURI(sound), name: '本地音频测试' });
  const code = `(function () {
    var before = fl.getDocumentDOM(), originalModified = before ? before.isModified() : null, doc = null;
    var report = { host: fl.version, ok: false };
    function quote(value) { return '"' + String(value).replace(/["\\\\\\x00-\\x1f]/g, function (c) { return '\\\\u' + ('0000' + c.charCodeAt(0).toString(16)).substr(-4); }) + '"'; }
    try {
      doc = fl.createDocument();
      if (!doc || doc === before || fl.getDocumentDOM() !== doc) throw new Error('Cannot isolate the probe document');
      doc.addNewRectangle({left:10,top:10,right:80,bottom:80},0);
      var timeline = doc.getTimeline(), visual = timeline.layers[0].name;
      doc.frameRate = 30;
      timeline.insertFrames(120, false, 0);
      timeline.addNewLayer('Unrelated probe layer', 'normal', true);
      timeline.currentLayer = 1;
      timeline.currentFrame = 5;
      var layerCount = timeline.layers.length;
      function insert(json) { return fl.runScript(${JSON.stringify(entry)}, 'AnShelfInsertAudio', json || ${JSON.stringify(request)}, ${JSON.stringify(localURI(root))}); }
      report.first = insert();
      var layers = timeline.layers, layer = layers[1], frame = layer.frames[5];
      report.layerCountUnchanged = layers.length === layerCount;
      report.visualPreserved = layer.name === visual && !!frame && frame.elements.length === 1;
      report.unrelatedUntouched = layers[0].name !== visual && !layers[0].frames[0].soundName;
      report.targetFrame = frame ? frame.startFrame + 1 : 0;
      report.sync = frame ? frame.soundSync : '';
      report.bound = !!(frame && frame.soundLibraryItem && frame.soundLibraryItem.itemType === 'sound');
      report.playhead = timeline.currentFrame + 1;
      report.selectedLayer = timeline.currentLayer;
      report.conflict = insert();
      timeline.currentFrame = 6;
      report.continuation = insert();
      timeline.currentFrame = 0;
      report.second = insert();
      report.reused = !!(layer.frames[0].soundLibraryItem && layer.frames[5].soundLibraryItem && layer.frames[0].soundLibraryItem.name === layer.frames[5].soundLibraryItem.name);
      timeline.currentFrame = 90;
      var withCheck = ${JSON.stringify(JSON.stringify({ sourceURI: localURI(sound), audioCheck: probeId }))};
      report.probe = insert(withCheck);
      report.exported = FLfile.exists(${JSON.stringify(localURI(path.join(root, 'bridge', probeId, 'previous' + path.extname(sound))))});
      var probePosition = /"probePosition":("[^"]*")/.exec(report.probe);
      if (!probePosition) throw new Error('Previous audio position was not returned');
      var later = withCheck.substring(0, withCheck.length - 1) + ',"previousAudio":{"position":' + probePosition[1] + ',"seconds":1.1}}';
      timeline.currentFrame = 89;
      report.moved = insert(later);
      timeline.currentFrame = 90;
      report.finishedSpan = insert(later);
      report.finishedPreserved = layer.frames[5].soundSync === 'stream' && !!layer.frames[5].soundName && layer.frames[90].startFrame === 90 && layer.frames[90].soundSync === 'stream';
      timeline.insertBlankKeyframe(105);
      timeline.currentFrame = 105;
      report.blank = insert();
      report.blankPreserved = layer.frames[90].soundSync === 'stream' && layer.frames[105].startFrame === 105 && layer.frames[105].soundSync === 'stream';
      layer.locked = true;
      report.locked = insert();
      var count = 0;
      for (var i = 0; i < doc.library.items.length; i++) if (doc.library.items[i].itemType === 'sound') count++;
      report.soundItems = count;
      layer.locked = false;
      doc.importFile(${JSON.stringify(localURI(oldSound))}, true, false, false);
      var oldName = ${JSON.stringify(collisionName)};
      var oldIndex = doc.library.findItemIndex(oldName);
      if (oldIndex < 0) throw new Error('Cannot create the original same-named library item');
      var oldItem = doc.library.items[oldIndex];
      timeline.layers[0].frames[0].soundLibraryItem = oldItem;
      timeline.currentLayer = 1;
      timeline.insertBlankKeyframe(115);
      timeline.currentFrame = 115;
      var collisionRequest = ${JSON.stringify(collisionRequest)};
      ${baseline ? `report.baselineCollision = fl.runScript(${JSON.stringify(localURI(baseline))}, 'AnShelfInsertAudio', collisionRequest, ${JSON.stringify(localURI(root))});` : ''}
      report.collision = insert(collisionRequest);
      var collisionFrame = timeline.layers[1].frames[115], collisionItem = collisionFrame && collisionFrame.soundLibraryItem;
      if (!collisionItem || collisionItem.name === oldName) throw new Error('New sound was not bound separately');
      var selectedName = collisionItem.name;
      report.collisionStream = collisionFrame.soundSync === 'stream' && collisionFrame.startFrame === 115 && timeline.currentFrame === 115;
      report.collisionLayerPreserved = timeline.layers.length === layerCount && timeline.currentLayer === 1;
      report.originalNamePreserved = timeline.layers[0].frames[0].soundLibraryItem.name === oldName && doc.library.findItemIndex(oldName) >= 0;
      report.scratchRemoved = !FLfile.exists(${JSON.stringify(localURI(path.join(root, 'bridge', probeId, 'anshelf-' + probeId + format)))});
      timeline.insertBlankKeyframe(117);
      timeline.currentFrame = 117;
      report.collisionRepeat = insert(collisionRequest);
      report.collisionReuse = timeline.layers[1].frames[117].soundLibraryItem.name === selectedName;
      if (!fl.saveDocument(doc, ${JSON.stringify(documentURI)})) throw new Error('Cannot save the isolated test document');
      fl.closeDocument(doc, false); doc = null;
      doc = fl.openDocument(${JSON.stringify(documentURI)});
      if (!doc || doc === before) throw new Error('Cannot reopen the isolated test document');
      var reopened = doc.getTimeline();
      var selected = reopened.layers[1].frames[115], old = reopened.layers[0].frames[0];
      report.collisionReopened = selected.soundSync === 'stream' && selected.soundLibraryItem.name === selectedName && old.soundLibraryItem.name === oldName;
      report.exportedSelected = selected.soundLibraryItem.exportToFile(${JSON.stringify(localURI(path.join(root, 'inserted-content' + format)))});
      report.exportedOriginal = old.soundLibraryItem.exportToFile(${JSON.stringify(localURI(path.join(root, 'original-content' + format)))});
      report.ok = true;
    } catch (error) { report.error = String(error.message || error); }
    finally {
      if (doc && doc !== before) fl.closeDocument(doc, false);
      if (before) fl.setActiveWindow(before);
      report.priorDocumentUnchanged = fl.getDocumentDOM() === before && (!before || before.isModified() === originalModified);
      var values = [];
      for (var key in report) values.push(quote(key) + ':' + (typeof report[key] === 'number' || typeof report[key] === 'boolean' ? String(report[key]) : quote(report[key])));
      FLfile.write(${JSON.stringify(localURI(resultPath))}, '{' + values.join(',') + '}');
    }
  }());`;
  await fs.writeFile(script, code, 'utf8');
  console.log(JSON.stringify({ script, resultPath, format: path.extname(sound) }, null, 2));
}

async function verify(resultPath) {
  const report = JSON.parse(await fs.readFile(resultPath, 'utf8'));
  console.log(JSON.stringify(report, null, 2));
  assert.equal(report.ok, true, report.error);
  assert.deepEqual(JSON.parse(report.first), { version: 1, ok: true, frame: 6 });
  assert.deepEqual(JSON.parse(report.second), { version: 1, ok: true, frame: 1 });
  assert.match(JSON.parse(report.conflict).error, /已有音频/);
  assert.match(JSON.parse(report.continuation).error, /已有音频/);
  assert.match(JSON.parse(report.locked).error, /锁定/);
  assert.equal(report.exported, true);
  assert.match(JSON.parse(report.moved).error, /位置已变化/);
  assert.deepEqual(JSON.parse(report.finishedSpan), { version: 1, ok: true, frame: 91 });
  assert.deepEqual(JSON.parse(report.blank), { version: 1, ok: true, frame: 106 });
  assert.equal(report.finishedPreserved, true); assert.equal(report.blankPreserved, true);
  assert.equal(report.targetFrame, 6); assert.equal(report.playhead, 6); assert.equal(report.selectedLayer, 1);
  assert.equal(report.layerCountUnchanged, true); assert.equal(report.unrelatedUntouched, true); assert.equal(report.reused, true);
  assert.equal(report.sync, 'stream'); assert.equal(report.bound, true); assert.equal(report.soundItems, 1);
  assert.equal(report.visualPreserved, true); assert.equal(report.priorDocumentUnchanged, true);
  if (report.baselineCollision) assert.match(JSON.parse(report.baselineCollision).error, /AN 元件库已有同名文件/);
  assert.deepEqual(JSON.parse(report.collision), { version: 1, ok: true, frame: 116 });
  assert.deepEqual(JSON.parse(report.collisionRepeat), { version: 1, ok: true, frame: 118 });
  for (const key of ['collisionStream', 'collisionLayerPreserved', 'originalNamePreserved', 'scratchRemoved', 'collisionReuse', 'collisionReopened', 'exportedSelected', 'exportedOriginal']) assert.equal(report[key], true, key);
  // JSFL exportToFile can pad WAVs. Check the original audio bytes that
  // Animate actually embedded in the saved FLA instead of the exported length.
  const directory = path.dirname(resultPath);
  const format = JSON.parse(report.probe).probeFormat;
  const originalName = '同名 音效.' + format;
  const archive = await JSZip.loadAsync(await fs.readFile(path.join(directory, 'collision.fla')), { checkCRC32: true });
  const original = archive.file('LIBRARY/' + originalName);
  const inserted = Object.values(archive.files).filter(entry => !entry.dir &&
    entry.name.replace(/\\/g, '/').startsWith('LIBRARY/AnShelfAudio/' + assetId + '/'));
  assert.ok(original, 'same-named original is still embedded');
  assert.equal(inserted.length, 1, 'only one copy of the selected asset is embedded');
  const originalBytes = await fs.readFile(path.join(directory, originalName));
  const insertedBytes = await fs.readFile(path.join(directory, 'assets', assetId, originalName));
  assert.ok(!originalBytes.equals(insertedBytes), 'fixtures must contain different audio');
  assert.deepEqual(await original.async('nodebuffer'), originalBytes, 'same-named original audio was not overwritten');
  assert.deepEqual(await inserted[0].async('nodebuffer'), insertedBytes, 'inserted audio is from the selected asset');
  console.log(`Verified embedded ${format.toUpperCase()} bytes for both audio items.`);
}

const operation = process.argv[2] === '--verify' && process.argv[3] ? verify(process.argv[3]) : prepare();
operation.catch(error => { console.error(error); process.exitCode = 1; });
