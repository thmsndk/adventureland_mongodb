"use strict";

// The item card's Type line (js/html.js render_item): weapons, offhands, armor, capes, accessories, orbs and tools
// show their kind, with the tier when they have one, green or red by whether the character can use them; elixirs,
// materials, scrolls and offerings show their kind in white; loose groupings without a name (quest, gem...) show none.
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const localization = require("../../languages");
const { read, load } = require("./helpers/server_vm");
const G = require("./helpers/design");

function cards() {
	const c = vm.createContext({
		G,
		colors: G.colors,
		console,
		window: {},
		character: null,
		last_selector: "",
		trade_slots: [],
		booster_items: [],
		calculate_item_properties: G.calculate_item_properties,
		calculate_item_grade: G.calculate_item_grade,
		calculate_item_value: G.calculate_item_value,
		clone: G.clone,
		is_string: G.is_string,
		is_array: Array.isArray,
		to_pretty_num: G.to_pretty_num,
		to_pretty_float: G.to_pretty_float,
		in_arr: (value, list) => list.includes(value),
		item_container: () => "",
		offhand_types: G.offhand_types,
		weapon_types: G.weapon_types,
		floor: Math.floor,
		max: Math.max,
		min: Math.min,
		round: Math.round,
	});
	vm.runInContext(read("js/phrases.js"), c);
	c.phrase.load("en", localization.browser_catalog("en"));
	vm.runInContext(read("js/html.js").match(/^var item_type_wearable = .*;$/m)[0], c);
	c.html_escape = G.html_escape;
	load(c, "js/html.js", [
		"render_item",
		"item_type_name",
		"render_prop_lines",
		"bold_prop_line",
		"prop_line",
		"prop_remains",
		"info_line",
	]);
	const card = (name, viewer) => {
		c.window.character = c.character = viewer ? { ctype: viewer, s: {}, slots: {} } : null;
		return c.render_item("html", { item: G.items[name], name, actual: { name, level: 0 } });
	};
	const line = (name, viewer) => {
		const m = card(name, viewer).match(
			/<div style='color: gray;'( class='clickable'[^>]*)?>Type<span style='color:white'>:<\/span><span style='color: ([^;]+);'> ([^<]+)<\/span><\/div>/,
		);
		return m && { text: m[3], color: m[2], clickable: !!m[1] };
	};
	return { line };
}

const GREEN = "#56A244",
	RED = "#CC3837";

test("armor, capes, accessories, orbs and tools show their kind and tier like weapons do", () => {
	const { line } = cards();
	assert.deepEqual(line("icecrown"), { text: "T3 Helmet", color: GREEN, clickable: false });
	assert.deepEqual(line("wintercoat"), { text: "T3 Chest Armor", color: GREEN, clickable: false });
	assert.deepEqual(line("xmashat"), { text: "T1.5 Helmet", color: GREEN, clickable: false });
	assert.deepEqual(line("jinglebell"), { text: "Amulet", color: GREEN, clickable: false });
	assert.deepEqual(line("hpbelt"), { text: "Belt", color: GREEN, clickable: false });
	assert.deepEqual(line("stealthcape"), { text: "Cape", color: GREEN, clickable: false });
	assert.deepEqual(line("pickaxe"), { text: "T1 Pickaxe", color: GREEN, clickable: false });
	assert.equal(line("orbg").text, "Orb");
});

test("the color follows the viewer's class, and weapons keep their class-modifier link", () => {
	const { line } = cards();
	assert.equal(line("djinncrown", "warrior").color, RED, "a Mage and Priest helmet is red for a Warrior");
	assert.equal(line("djinncrown", "mage").color, GREEN);
	assert.deepEqual(line("starlightmace", "priest"), { text: "T3 Priest Mace", color: GREEN, clickable: true });
	assert.equal(line("starlightmace", "warrior").color, RED);
	assert.deepEqual(line("frostquiver", "ranger"), { text: "T3 Quiver", color: GREEN, clickable: true });
	assert.equal(line("frostquiver", "mage").color, RED);
});

test("named non-equipment kinds show in white, and loose groupings show no Type line", () => {
	const { line } = cards();
	assert.deepEqual(line("frostcore"), { text: "Material", color: "white", clickable: false });
	assert.deepEqual(line("elixirluck"), { text: "Elixir", color: "white", clickable: false });
	assert.deepEqual(line("scroll0"), { text: "Scroll", color: "white", clickable: false });
	assert.deepEqual(line("strscroll"), { text: "Stat Scroll", color: "white", clickable: false });
	assert.deepEqual(line("offering"), { text: "Offering", color: "white", clickable: false });
	for (const name of ["gem0", "seashell", "hpot0", "funtoken", "mysterybox"]) assert.equal(line(name), null, name);
});
