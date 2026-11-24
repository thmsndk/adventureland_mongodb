"use strict";

// Shells are rarely a drop: since 24 November 2026 every Shells row reachable by farming (monster tables, the
// exchanges of dropped items and gems, and Old Paper Money, which exchanges for 800 Shells) pays 1/50 as often.
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const G = require("./helpers/design");
const { load, read } = require("./helpers/server_vm");

// The chance one exchange pays Shells, following "open" rows into their tables, as the exchange roll weighs them.
function shells_chance(name) {
	const table = G.drops[name],
		total = table.reduce((sum, row) => sum + row[0], 0);
	return table.reduce((p, row) => {
		if (row[1] === "shells") return p + row[0] / total;
		if (row[1] === "open") return p + (row[0] / total) * shells_chance(row[2]);
		return p;
	}, 0);
}

test("exchanges pay Shells 1/50 as often as before", () => {
	// one exchange each: 1 Candy Cane, 1 Mistletoe, 20 Xmas Ornaments, 1 Raw Emerald, 1 Tiny Ruby, 10 Candy Pops
	const before = { candycane: 1514, mistletoe: 33151, ornament: 33118, gem0: 7801, gem1: 1414, candypop: 496001 };
	const now = {
		candycane: 75650,
		mistletoe: 1657341,
		ornament: 1655705,
		gem0: 390011,
		gem1: 70651,
		candypop: 24800001,
	};
	for (const name in now) {
		assert.equal(Math.round(1 / shells_chance(name)), now[name], name);
		assert.ok(Math.abs(now[name] / before[name] - 50) < 0.1, name);
	}
});

test("Goo, Froggies and Lunar New Year drop Shells and Old Paper Money 1/50 as often", () => {
	const row = (list, reward) => list.find((entry) => entry[1] === reward);
	const fiftieth = (rate, before) => assert.equal(+(before / rate).toFixed(9), 50);
	fiftieth(row(G.drops.monsters.goo, "shells")[0], 0.1 / 800000);
	fiftieth(row(G.drops.monsters.frog, "5bucks")[0], 1 / 100000);
	const c = vm.createContext({});
	vm.runInContext(read("design/events.js").split("function apply_event_flags")[0], c);
	fiftieth(row(vm.runInContext("event_rules", c).lunarnewyear.drops, "5bucks")[0], 0.000000005);
	// the conversion itself is unchanged: one Old Paper Money is still 800 Shells
	assert.equal(row(G.drops["5bucks"], "shells")[2], 800);
});

test("the real exchange roll pays 200 Shells only inside the Candy Cane's narrower Shells band", () => {
	const table = G.drops.candycane,
		total = table.reduce((sum, row) => sum + row[0], 0),
		shells = table.find((row) => row[1] === "shells");
	let upto = 0;
	for (const row of table) {
		upto += row[0];
		if (row === shells) break;
	}
	const band_start = upto - shells[0];
	assert.equal(shells[0], 0.0002);
	const roll = (fraction) => {
		const paid = [];
		const context = vm.createContext({
			G,
			D: { drops: G.drops },
			Math: Object.assign(Object.create(Math), { random: () => fraction }),
			is_array: Array.isArray,
			clone: (value) => JSON.parse(JSON.stringify(value)),
			add_shells: (_, amount, from) => paid.push([amount, from]),
			create_new_item: (name) => ({ name }),
			add_item: (_, item) => (paid.push([item.name]), 0),
			item_message: () => ({}),
			colors: {},
			character_slots: [],
		});
		load(context, "node/server_functions.js", ["exchange"]);
		const player = { name: "Exchanger", p: { acx: {} }, socket: { emit() {} } };
		context.exchange(player, "candycane");
		return paid;
	};
	assert.deepEqual(roll((band_start + 0.00001) / total), [[200, "candycane"]]);
	assert.deepEqual(roll((upto - 0.00001) / total), [[200, "candycane"]]);
	assert.deepEqual(roll((band_start - 0.000005) / total), [["northstar"]], "just below the band is the row before it");
});
