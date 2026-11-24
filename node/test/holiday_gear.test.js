"use strict";

// Holiday Season 2026 gear: the five items load through the armor and weapon normalization with their art in the
// shared 20x20 sheet, Leo crafts the two recipes through the real craft handler (exact ingredient levels only), and the
// Ice Golem, Grinch and healed Reindeer roll the three new rows through the real monster drop roll.
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const G = require("./helpers/design");
const { load, read, socketHandler } = require("./helpers/server_vm");

const plain = (value) => JSON.parse(JSON.stringify(value));
const GEAR = ["frostquiver", "wintercoat", "icecrown", "starlightmace", "jinglebell"];

test("the five items load with their tiers, normalized defenses, set, glow accent and art", () => {
	const loaded = Object.fromEntries(GEAR.map((name) => [name, G.items[name]]));
	assert.deepEqual(
		GEAR.map((name) => [name, loaded[name].type, loaded[name].tier]),
		[
			["frostquiver", "quiver", 3],
			["wintercoat", "chest", 3],
			["icecrown", "helmet", 3],
			["starlightmace", "weapon", 3],
			["jinglebell", "amulet", undefined],
		],
	);
	// the armor loop derives the coat's and the crown's defenses and generic stat; the weapon loop the Scepter's attack
	assert.equal(loaded.wintercoat.armor, 42);
	assert.equal(loaded.wintercoat.resistance, 28);
	assert.equal(loaded.wintercoat.stat, 3);
	assert.equal(loaded.icecrown.armor, 25);
	assert.equal(loaded.icecrown.fzresistance, 20);
	assert.equal(loaded.starlightmace.attack, 30);
	assert.deepEqual(plain(loaded.starlightmace.class), ["priest"]);
	assert.deepEqual(plain(loaded.jinglebell.grades), [0, 0, 6, 7]);
	for (const name of GEAR) {
		assert.equal(loaded[name].exclusive, true, name + " stays out of the Glitch pools");
		for (const pool of ["glitch", "lglitch"])
			assert.ok(!JSON.stringify(G.drops[pool] || []).includes('"' + name + '"'), name + " in " + pool);
		assert.match(loaded[name].cx.accent, /^#[0-9A-F]{6}$/);
		assert.equal(G.positions[name][0], "rawitems");
	}
	assert.deepEqual(
		["wintercoat", "starlightmace", "jinglebell"].filter((name) => G.sets.holidays.items.includes(name)),
		["wintercoat", "starlightmace", "jinglebell"],
	);
});

G.geometry = {};
G.T = {};
G.can_buy = {};
G.process_game_data();

function crafting(items, gold) {
	const messages = [],
		failures = [];
	const player = {
		...G.maps.main.ref.craftsman,
		name: "Crafter",
		gold,
		items,
		citems: plain(items),
		esize: 42 - items.length,
		s: {},
		socket: { emit() {} },
	};
	const context = vm.createContext({
		...G,
		G,
		D: { drops: G.drops },
		B: { sell_dist: 100 },
		instances: { main: {} },
		players: { crafter: player },
		socket: { id: "crafter" },
		gameplay: "normal",
		a_score: {},
		Math: Object.assign(Object.create(Math), { random: () => 0.999999 }),
		cache_item: plain,
		resend() {},
		xy_emit() {},
		remove_entity_emit() {},
		success_response: (...args) => messages.push(args),
		fail_response: (...args) => failures.push(args),
		broadcast: (...args) => messages.push(["broadcast", ...args]),
	});
	load(context, "node/server.js", ["create_new_item", "consume", "add_item"]);
	load(context, "node/server_functions.js", ["get_npc_coords", "chest_exchange", "item_to_phrase"]);
	const functions = read("node/server_functions.js"),
		start = functions.indexOf("D.craftmap = {};");
	vm.runInContext(functions.slice(start, functions.indexOf("process_game_data();", start)), context);
	return { context, player, messages, failures };
}

const ingredients = (name, level_override) =>
	G.craft[name].items.map(([q, item, level]) => ({
		name: item,
		...(G.items[item].s
			? { q }
			: { level: level_override !== undefined && level !== undefined ? level_override : level || 0 }),
	}));

test("Leo crafts both recipes through the real handler, next to an ordinary recipe", () => {
	for (const name of ["frostquiver", "wintercoat", "candycanesword"]) {
		const { context, player, messages, failures } = crafting(ingredients(name), G.craft[name].cost);
		socketHandler(context, "craft")({ items: G.craft[name].items.map((_, index) => [index, index]) });
		assert.deepEqual(failures, [], name);
		assert.equal(player.gold, 0, name);
		assert.deepEqual(plain(player.items.filter(Boolean)), [{ name, level: 0, oo: "Crafter" }], name);
		assert.equal(messages.filter((m) => m[0] === "craft").at(-1)[1].name, name);
	}
});

test("the recipes take only the exact ingredient levels, so a +7 quiver or a +3 sweater is never consumed", () => {
	for (const [name, level] of [
		["frostquiver", 7],
		["wintercoat", 3],
	]) {
		const items = ingredients(name, level);
		const { context, player, failures } = crafting(items, G.craft[name].cost);
		socketHandler(context, "craft")({ items: G.craft[name].items.map((_, index) => [index, index]) });
		assert.equal(failures.length, 1, name);
		assert.equal(player.gold, G.craft[name].cost, name + " keeps its gold");
		assert.deepEqual(plain(player.items), plain(items), name + " keeps every ingredient");
	}
});

test("the Ice Golem, the Grinch and the healed Reindeer roll the new rows through the real drop roll", () => {
	assert.deepEqual(plain(G.drops.monsters.icegolem.at(-1)), [0.06, "icecrown"]);
	assert.deepEqual(plain(G.drops.monsters.grinch.at(-1)), [0.03, "starlightmace"]);
	assert.deepEqual(plain(G.drops.monsters.rudolph.at(-1)), [0.03, "jinglebell"]);
	const roll = (type, random) => {
		const context = vm.createContext({
			...G,
			G,
			D: { drops: G.drops },
			B: { drop_table_multiplier: 1 },
			mode: {},
			Math: Object.assign(Object.create(Math), { random: () => random }),
			is_in_pvp: () => false,
			has_home_server_bonus: () => false,
			anniversary_rules: { sliceForAccount: () => null, SLICES: [] },
			anniversary_is_active: () => false,
		});
		load(context, "node/server.js", ["roll_monster_drops", "drop_item_logic", "create_new_item"]);
		load(context, "node/server_functions.js", ["chest_exchange"]);
		const drop = { items: [], cash: 0 };
		context.roll_monster_drops(
			{ luckm: 1, owner: "US_test" },
			{ type, level: 1, mult: 1, luckx: 1, max_hp: G.monsters[type].hp, map: "winterland" },
			drop,
			1,
			null,
			{ table_only: true },
		);
		return drop.items.map((item) => item.name);
	};
	assert.ok(roll("icegolem", 0.059).includes("icecrown"));
	assert.ok(!roll("icegolem", 0.061).includes("icecrown"));
	assert.ok(roll("grinch", 0.029).includes("starlightmace"));
	assert.ok(!roll("grinch", 0.031).includes("starlightmace"));
	assert.ok(roll("rudolph", 0.029).includes("jinglebell"));
	assert.ok(!roll("rudolph", 0.031).includes("jinglebell"));
});
