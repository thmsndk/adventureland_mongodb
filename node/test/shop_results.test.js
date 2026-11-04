"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { load } = require("./helpers/server_vm");
const G = require("./helpers/design");

function shop() {
	const socket = new EventEmitter(),
		requests = [];
	const character = { cash: G.items.cosmo0.cash + 1 };
	const c = vm.createContext({
		G,
		character,
		RESOLVE_ALL: false,
		setTimeout,
		clearTimeout,
		max: Math.max,
		is_string: (value) => typeof value === "string",
		randomStr: () => "shop-result-request",
		parent: {
			socket,
			G,
			character,
			buy(name, quantity) {
				requests.push({ event: "buy", name, quantity });
				return Promise.resolve({ success: true });
			},
			buy_with_shells(name, quantity, request_id) {
				requests.push({ event: "buy_with_cash", name, quantity, request_id });
				return Promise.resolve({ response: "data", place: "buy_with_cash", success: false, in_progress: true });
			},
		},
	});
	load(c, "js/runner_functions.js", ["buy", "buy_with_shells"]);
	return { c, socket, requests };
}

test("CODE buy waits for its own Shell purchase to complete", async () => {
	const h = shop();
	let settled = false;
	const pending = h.c.buy("cosmo0", 1).then((result) => {
		settled = true;
		return result;
	});
	await Promise.resolve();
	assert.equal(h.requests[0].event, "buy_with_cash");
	assert.equal(settled, false, "the queued acknowledgement is not the purchase result");
	h.socket.emit("game_response", { response: "shell_purchase_complete", request_id: "other" });
	await Promise.resolve();
	assert.equal(settled, false);
	h.socket.emit("game_response", {
		response: "shell_purchase_complete",
		request_id: h.requests[0].request_id,
		name: "cosmo0",
		quantity: 1,
		cost: G.items.cosmo0.cash,
	});
	const result = await pending;
	assert.equal(result.success, true);
	assert.equal(result.cost, G.items.cosmo0.cash);
	assert.equal(result.place, "buy_with_cash");
	assert.equal(h.socket.listenerCount("game_response"), 0);
});

test("CODE buy reports a failed Shell purchase instead of returning its acknowledgement", async () => {
	const h = shop();
	const pending = h.c.buy("cosmo0");
	const rejected = assert.rejects(pending, (error) => error.failed && error.reason === "not_enough");
	h.socket.emit("game_response", {
		response: "shell_purchase_failed",
		request_id: h.requests[0].request_id,
		reason: "not_enough",
	});
	await rejected;
	assert.equal(h.socket.listenerCount("game_response"), 0);
});

test("ordinary gold purchases retain their existing routing and quantity", async () => {
	const h = shop();
	await h.c.buy("hpot0", 100);
	assert.deepEqual(h.requests, [{ event: "buy", name: "hpot0", quantity: 100 }]);
	h.c.character.cash = 0;
	await h.c.buy("cosmo0", 1);
	assert.equal(h.requests[1].event, "buy");
});

test("an early Shell purchase rejection cleans up the completion listeners", async () => {
	const h = shop();
	h.c.parent.buy_with_shells = () => Promise.reject({ failed: true, reason: "npc_misclickp" });
	await assert.rejects(h.c.buy("cosmo0"), (error) => error.reason === "npc_misclickp");
	assert.equal(h.socket.listenerCount("game_response"), 0);
	assert.equal(h.socket.listenerCount("disconnect"), 0);
});
