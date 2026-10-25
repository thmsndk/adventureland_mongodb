"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const G = require("./helpers/design");
const { read, extract, load, socketHandler } = require("./helpers/server_vm");
const plain = (value) => JSON.parse(JSON.stringify(value));

function fixture(item = { name: "blade", level: 7, p: "shiny", ps: ["shiny", "lucky"] }) {
	const position = G.maps.desertland.npcs.find((npc) => npc.id === "titlekeeper").position;
	const npc = { map: "desertland", x: position[0], y: position[1] };
	const events = [],
		player = {
			id: "Fixture",
			map: "desertland",
			in: "desertland",
			x: npc.x,
			y: npc.y,
			items: Array(42).fill(null),
			citems: [],
			gold: 10000,
		};
	player.items[0] = plain(item);
	const c = vm.createContext({
		...G,
		G: { ...G, maps: { ...G.maps, desertland: { ...G.maps.desertland, ref: { titlekeeper: npc } } } },
		players: { Fixture: player },
		socket: { id: "Fixture" },
		B: { sell_dist: 400 },
		ls_method: "item_title",
		current_socket: { emit: (event, data) => events.push(plain(data)) },
		resend() {},
		item_p_ignore: {},
	});
	load(c, "node/server_functions.js", ["fail_response", "success_response", "cache_item", "seen_item_matches"]);
	const handler = socketHandler(c, "item_title");
	function run(title, extra = {}) {
		handler({ num: 0, title, item: plain(player.items[0]), ...extra });
		return events.at(-1);
	}
	return { c, player, events, run, handler };
}

test("switching an earned title charges the configured fee and preserves the item", () => {
	const f = fixture({
		name: "blade",
		level: 7,
		p: "shiny",
		ps: ["lucky"],
		stat_type: "str",
		l: "s",
		ld: "fixture",
		acl: "owner",
		data: { origin: "fixture" },
	});
	const before = plain(f.player.items[0]);
	assert.deepEqual(f.run("lucky"), {
		response: "data",
		place: "item_title",
		success: true,
		num: 0,
		title: "lucky",
		cost: 1000,
		changed: true,
	});
	assert.equal(f.player.gold, 10000 - G.npcs.titlekeeper.cost);
	assert.deepEqual(f.player.items[0], { ...before, p: "lucky", ps: ["lucky", "shiny"] });
	assert.deepEqual(plain(f.player.citems[0]), f.player.items[0]);
	assert.equal(f.run("shiny").success, true);
	assert.deepEqual(f.player.items[0].ps, ["lucky", "shiny"]);
	assert.equal(f.player.gold, 8000);
});

test("only the chosen title applies, and an already active title is free", () => {
	const f = fixture();
	const shiny = G.calculate_item_properties(f.player.items[0]);
	f.run("lucky");
	const lucky = G.calculate_item_properties(f.player.items[0]);
	assert.equal(lucky.luck - shiny.luck, 2);
	assert.equal(shiny.attack - lucky.attack, 4);
	f.player.gold = 0;
	const item = plain(f.player.items[0]);
	assert.deepEqual(f.run("lucky"), {
		response: "data",
		place: "item_title",
		success: true,
		num: 0,
		title: "lucky",
		cost: 0,
		changed: false,
	});
	assert.deepEqual(f.player.items[0], item);
	assert.equal(f.player.gold, 0);
});

test("legacy titles and a whole stack can be restored without changing quantity", () => {
	const f = fixture({ name: "cake", q: 17, p: "shiny", ps: ["legacy", "shiny"] });
	assert.equal(f.run("legacy").success, true);
	assert.equal(f.player.items[0].p, "legacy");
	assert.equal(f.player.items[0].q, 17);
	assert.deepEqual(f.player.items[0].ps, ["legacy", "shiny"]);
});

test("invalid, unearned and spoofed selections never change items or gold", () => {
	for (const [title, extra, expected] of [
		["sniper", {}, "title_not_unlocked"],
		["constructor", {}, "title_not_unlocked"],
		[null, {}, "title_not_unlocked"],
		["lucky", { num: -1 }, "invalid"],
		["lucky", { num: 0.5 }, "invalid"],
		["lucky", { num: "0" }, "invalid"],
		["lucky", { num: 42 }, "invalid"],
		["lucky", { num: 1 }, "no_item"],
		["lucky", { item: null }, "item_changed"],
		["sniper", { item: { name: "blade", level: 7, p: "shiny", ps: ["shiny", "lucky", "sniper"] } }, "item_changed"],
	]) {
		const f = fixture(),
			before = plain(f.player);
		assert.equal(f.run(title, extra).reason, expected);
		assert.deepEqual(f.player, before);
	}
});

test("bank, distance, funds and busy-item checks happen before charging", () => {
	for (const [change, reason] of [
		[
			(p) => {
				p.user = {};
			},
			"cant_in_bank",
		],
		[
			(p) => {
				p.map = "main";
			},
			"distance",
		],
		[
			(p) => {
				p.x += 401;
			},
			"distance",
		],
		[
			(p) => {
				p.gold = 999;
			},
			"gold_not_enough",
		],
		[
			(p) => {
				p.items[0].b = true;
			},
			"item_blocked",
		],
		[
			(p) => {
				p.items[0].giveaway = true;
			},
			"item_blocked",
		],
		[
			(p) => {
				p.items[0].r = true;
			},
			"item_blocked",
		],
	]) {
		const f = fixture();
		change(f.player);
		const before = plain(f.player);
		assert.equal(f.run("lucky").reason, reason);
		assert.deepEqual(f.player, before);
	}
	const f = fixture();
	f.player.map = "main";
	f.player.computer = true;
	assert.equal(f.run("lucky").success, true);
	delete f.c.players.Fixture;
	assert.equal(f.run("shiny").reason, "invalid");
});

test("a moved item, changed stack and stale double-click are refused without another charge", () => {
	const f = fixture(),
		seen = plain(f.player.items[0]);
	f.run("lucky");
	assert.equal(f.run("lucky", { item: seen }).reason, "item_changed");
	assert.equal(f.player.gold, 9000);
	f.player.items[0] = { ...seen, level: 8 };
	assert.equal(f.run("lucky", { item: seen }).reason, "item_changed");
	const stack = fixture({ name: "cake", q: 3, p: "shiny", ps: ["shiny", "lucky"] });
	const original = plain(stack.player.items[0]);
	stack.player.items[0].q = 4;
	assert.equal(stack.run("lucky", { item: original }).reason, "item_changed");
	assert.equal(stack.player.gold, 10000);
});

test("stacking compares earned titles while preserving ordinary and Cave material stacking", () => {
	const a = { name: "cake", q: 2, p: "glitched", ps: ["lucky", "glitched"] };
	assert.equal(G.can_stack(a, { ...a, ps: ["glitched"] }), false);
	assert.equal(G.can_stack(a, { ...a, ps: ["glitched", "lucky", "lucky"] }), true);
	assert.equal(G.can_stack({ name: "cake", q: 2, p: "glitched" }, { ...a, ps: ["glitched"] }), true);
	assert.equal(G.can_stack({ name: "cake", q: 2 }, { name: "cake", q: 3 }), true);
	assert.equal(G.can_stack({ name: "cake", q: 2, p: "cavefound", ps: ["cavefound"] }, { name: "cake", q: 3 }), true);
	assert.deepEqual(
		plain(G.item_title_choices({ p: "shiny", ps: ["lucky", "shiny", "constructor", "missing", "lucky"] })),
		["shiny", "lucky"],
	);
});

test("native CODE emits the item snapshot and returns the real handler result", async () => {
	const f = fixture();
	const c = vm.createContext({ character: f.player, clone: plain, Number, Promise, parent: null });
	let resolve, reject;
	c.push_deferred = () =>
		new Promise((a, b) => {
			resolve = a;
			reject = b;
		});
	c.rejecting_promise = (data) => Promise.reject({ ...data, failed: true });
	c.socket = {
		emit(event, data) {
			assert.equal(event, "item_title");
			f.handler(plain(data));
			const result = f.events.at(-1);
			result.failed ? reject(result) : resolve(result);
		},
	};
	vm.runInContext(extract(read("js/functions.js"), "set_item_title"), c);
	const runner = vm.createContext({ parent: c });
	vm.runInContext(extract(read("js/runner_functions.js"), "set_item_title"), runner);
	assert.equal((await runner.set_item_title(0, "lucky")).title, "lucky");
	await assert.rejects(runner.set_item_title(0, "sniper"), (error) => error.reason === "title_not_unlocked");
	await assert.rejects(runner.set_item_title("0", "lucky"), (error) => error.reason === "invalid");
});

test("new visual entry points are harmless with fake PIXI and no graphics", () => {
	const c = vm.createContext({ no_graphics: true });
	vm.runInContext(read("js/pixi/fake/pixi.min.js"), c);
	for (const name of [
		"render_titlekeeper",
		"render_titlekeeper_service",
		"select_titlekeeper_item",
		"select_titlekeeper_title",
		"render_titlekeeper_choices",
		"submit_titlekeeper",
	]) {
		vm.runInContext(extract(read("js/html.js"), name), c);
		assert.doesNotThrow(() => c[name]());
	}
});
