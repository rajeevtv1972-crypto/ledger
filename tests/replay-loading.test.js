import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const source = readFileSync(new URL("../assets/chart-terminal.js", import.meta.url), "utf8");
const handler = source.split("\n").find(line => line.startsWith('$("replay").onclick='));

function chart(overrides = {}) {
  assert.ok(handler);
  const dialog = [], status = [], actions = [];
  const nodes = {
    replay: {}, replayStart: {}, replayError: {},
    replayCancelPick: {click(){actions.push("cancel");}}, live: {click(){actions.push("exit");}}
  };
  const context = {
    $: id => nodes[id], replayPicking: false, replayData: null,
    busy: false, historyBusy: false,
    data: [600, 660, 720, 780].map(time => ({time})),
    istStamp: t => String(t), showDialog: id => dialog.push(id), notify: message => status.push(message),
    ...overrides
  };
  runInNewContext(handler, context);
  return { nodes, context, status, dialog, actions, click: () => nodes.replay.onclick() };
}

test("Replay does not open with old candle bounds during a date or chart load", () => {
  for (const state of ["historyBusy", "busy"]) {
    const x = chart({[state]: true});
    x.click();
    assert.deepEqual(x.dialog, []);
    assert.deepEqual(x.status, ["Wait for history to finish loading."]);
    assert.equal(x.nodes.replayStart.value, undefined);
    x.context[state] = false;
    x.context.data = [60, 120, 180, 240].map(time => ({time}));
    x.click();
    assert.deepEqual(x.dialog, ["replayDialog"]);
    assert.equal(x.nodes.replayStart.value, "60");
    assert.equal(x.nodes.replayStart.min, "60");
    assert.equal(x.nodes.replayStart.max, "180");
  }
});

test("Replay cancellation and exit remain available without opening a new picker", () => {
  const picking = chart({historyBusy: true, replayPicking: true});
  picking.click();
  assert.deepEqual(picking.actions, ["cancel"]);
  const active = chart({historyBusy: true, replayData: []});
  active.click();
  assert.deepEqual(active.actions, ["exit"]);
});
