"use strict";

// Shells are not farmed: since 24 November 2026 no exchange pays Shells except Old Paper Money (800 Shells), and the
// two monster drops that lead to Shells (Goo's Shells, Old Paper Money from Froggies and Lunar New Year) are 1/50 as
// common as before.
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const G = require("./helpers/design");
const { load, read } = require("./helpers/server_vm");

// Whether one exchange of this table can pay Shells, following "open" rows into the tables they open.
function pays_shells(name, seen = []) {
	return G.drops[name].some(
		(row) =>
			row[1] === "shells" || (row[1] === "open" && !seen.includes(row[2]) && pays_shells(row[2], seen.concat(name))),
	);
}

test("no exchange pays Shells except Old Paper Money", () => {
	const exchangeables = Object.keys(G.items).filter((name) => G.items[name].e && G.drops[name]);
	assert.ok(exchangeables.length > 40);
	assert.deepEqual(
		exchangeables.filter((name) => pays_shells(name)),
		["5bucks"],
	);
	// the Christmas exchanges, the gems and Candy Pop, which paid Shells until now
	for (const name of ["candycane", "mistletoe", "ornament", "gem0", "gem1", "candypop"])
		assert.equal(pays_shells(name), false, name);
});

test("Goo, Froggies and Lunar New Year drop Shells and Old Paper Money 1/50 as often", () => {
	const row = (list, reward) => list.find((entry) => entry[1] === reward);
	const fiftieth = (rate, before) => assert.equal(+(before / rate).toFixed(9), 50);
	fiftieth(row(G.drops.monsters.goo, "shells")[0], 0.1 / 800000);
	fiftieth(row(G.drops.monsters.frog, "5bucks")[0], 1 / 100000);
	const c = vm.createContext({});
	vm.runInContext(read("design/events.js").split("function apply_event_flags")[0], c);
	fiftieth(row(vm.runInContext("event_rules", c).lunarnewyear.drops, "5bucks")[0], 0.000000005);
});

test("the real exchange roll: Old Paper Money still pays 800 Shells, the top of a Candy Cane roll is the North Star", () => {
	const roll = (name, fraction) => {
		const paid = [];
		const context = vm.createContext({
			G,
			D: { drops: G.drops },
			Math: Object.assign(Object.create(Math), { random: () => fraction }),
			is_array: Array.isArray,
			clone: (value) => JSON.parse(JSON.stringify(value)),
			add_shells: (_, amount, from) => paid.push([amount, from]),
			create_new_item: (item) => ({ name: item }),
			add_item: (_, item) => (paid.push([item.name]), 0),
			item_message: () => ({}),
			colors: {},
			character_slots: [],
		});
		load(context, "node/server_functions.js", ["exchange"]);
		context.exchange({ name: "Exchanger", p: { acx: {} }, socket: { emit() {} } }, name);
		return paid;
	};
	assert.deepEqual(roll("5bucks", 0.999), [[800, "5bucks"]]);
	// the Candy Cane's Shells row was its last; the top of the roll now lands on the row before it
	assert.equal(G.drops.candycane.at(-1)[1], "northstar");
	assert.deepEqual(roll("candycane", 0.9999999), [["northstar"]]);
});
