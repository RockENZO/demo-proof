#!/usr/bin/env bash
# Run from the repository root after installing Playwright Chromium.
set -euo pipefail
root="$PWD"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
archive=$(npm pack --ignore-scripts --silent --pack-destination "$work")
cd "$work"
echo '{"private":true,"type":"module"}' > package.json
npm install --ignore-scripts --no-fund --no-audit "./$archive"
node_modules/.bin/demo-proof verify --manifest "$root/docs/demo/manifest.json"
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFile, writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {VERSION} from '@rockenzo/demo-proof';
import {verify} from '@rockenzo/demo-proof/verify';
import {createExampleServer} from './node_modules/@rockenzo/demo-proof/examples/weather/server.mjs';

const read = async path => JSON.parse(await readFile(path, 'utf8'));
const pkg = 'node_modules/@rockenzo/demo-proof/';
assert.equal(VERSION, (await read(pkg+'package.json')).version);
assert.equal(typeof verify, 'function');

const server = createExampleServer();
server.listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const config = await read(pkg+'examples/weather/demo-proof.json');
  config.url = 'http://127.0.0.1:'+server.address().port+'/';
  // Let the page load but deliberately refuse its weather request.
  config.fixtures = [];
  config.steps = [{action:'expectText', selector:'#status', text:'Snapshot unavailable.'}];
  await writeFile('case.json', JSON.stringify(config));
  await assert.rejects(promisify(execFile)('node_modules/.bin/demo-proof',
    ['capture','--config','case.json','--out','failed']), err => {
    assert.equal(err.code, 1);
    assert.match(err.stderr, /GET \/api\/weather: not declared/);
    return true;
  });
  const failure = await read('failed/failure.json');
  assert.equal(failure.verifiedExport, false);
  assert.equal(failure.diagnostic.stage, 'finish');
  assert.deepEqual(failure.diagnostic.blockedRequests,
    [{method:'GET', path:'/api/weather', reason:'undeclared'}]);
} finally {
  server.close();
  server.closeAllConnections();
}
JS
