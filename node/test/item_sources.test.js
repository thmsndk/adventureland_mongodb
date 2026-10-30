"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { read, load, localize } = require("./helpers/server_vm");

const design = localize(vm.createContext({ console: { log() {} } }));
for (const name of ["multipliers", "conditions", "items", "npcs", "drops"])
	vm.runInContext(read("design/" + name + ".js"), design, { filename: name });

function render(name, data = {}, cosmetic) {
	const icons = [];
	const context = vm.createContext({
		ProgressionSources: require("../../js/progression/sources"),
		G: Object.assign(
			{
				items: design.items,
				npcs: design.npcs,
				drops: design.drops,
				maps: { main: { name: "Mainland" } },
				tokens: {},
				craft: {},
				dismantle: {},
			},
			data,
		),
		colors: { property: "white", inspect: "white" },
		clone: structuredClone,
		sprite: (name) => "<sprite>" + name + "</sprite>",
		bold_prop_line: (key, value) => key + value,
		to_pretty_fraction: (value) => "odds:" + value,
		item_container: (options, item) => {
			icons.push({ options, item: { ...item } });
			return "<item>" + item.name + "</item>";
		},
	});
	load(context, "js/html.js", ["render_item_help"]);
	const html = context.render_item_help(null, name, 0, true, cosmetic);
	return {
		html,
		sources: icons.filter((entry) => entry.options.onclick.includes("render_item_popup(")).map((entry) => entry.item),
	};
}

test("loaded anniversary equipment lists nested gifts and direct cake exchanges", () => {
	for (const [, name] of design.drops.anniversary_equipment) {
		const { sources } = render(name);
		assert(
			sources.some((item) => item.name === "anniversarygift"),
			name + " comes from Anniversary Gifts",
		);
		assert(
			sources.some((item) => item.name === "sixcake"),
			name + " comes from cake",
		);
		assert.equal(sources.filter((item) => item.name === "anniversarygift").length, 1);
	}
});

test("ordinary NPC, monster and exchange sources keep their existing renderer and odds", () => {
	const { html, sources } = render("hpot0");
	assert.match(html, /smart_smart_move\("npc","fancypots"\)/);
	const [odds, name] = design.drops.monsters.goo.find((row) => row[0] > 0 && design.items[row[1]]);
	const monster = render(name).html;
	assert.match(monster, /smart_smart_move\("monster","goo"\)/);
	assert(monster.includes("odds:" + odds));
	assert(sources.length > 0);
});

test("nested and bonus sources have no depth limit and terminate on shared or cyclic paths", () => {
	const items = { target: {}, gift: { e: 1 }, bonusgift: { e: 1 }, disabled: { e: 1 } };
	const drops = {
		monsters: { nested: [[1, "open", "a"]], direct: [[0.25, "target"]], disabled: [[0, "target"]] },
		maps: { main: [[1, "open", "b"]], hidden: [[1, "target"]] },
		gift: [
			[1, "open", "a"],
			[1, "open", "b"],
		],
		a: [[1, "open", "b"]],
		b: [[1, "open", "c"]],
		c: [[1, "open", "d"]],
		d: [[1, "open", "e"]],
		e: [
			[1, "target"],
			[1, "open", "a"],
		],
		bonusgift: [[1, "gold"]],
		bonusgift_bonus: [[0.01, "open", "a"]],
		disabled: [[0, "open", "a"]],
	};
	const { html, sources } = render("target", { items, drops });
	assert.deepEqual(sources, [
		{ name: "gift", level: 0 },
		{ name: "bonusgift", level: 0 },
	]);
	assert.match(html, /smart_smart_move\("monster","nested"\)/);
	assert.match(html, /smart_smart_move\("monster","direct"\)/);
	assert.match(html, /odds:0.25/);
	assert.match(html, /render_travel\("main"\)/);
	assert.doesNotMatch(html, /"disabled"|"hidden"/);
});

test("leveled exchanges use the same +0 and higher table keys as the server", () => {
	const { sources } = render("target", {
		items: { target: {}, leveled: { e: 1, upgrade: {} }, compound: { e: 1, compound: {} } },
		drops: {
			monsters: {},
			maps: {},
			leveled0: [[1, "target"]],
			leveled2: [[1, "open", "reward"]],
			compound0: [[1, "open", "reward"]],
			compound3: [[1, "gold"]],
			compound3_bonus: [[0.1, "target"]],
			reward: [[1, "target"]],
		},
	});
	assert.deepEqual(sources, [
		{ name: "leveled", level: 0 },
		{ name: "leveled", level: 2 },
		{ name: "compound", level: 0 },
		{ name: "compound", level: 3 },
	]);
});

test("exact drop odds use the matching denominator without an extra factor of ten", () => {
	const context = vm.createContext({});
	load(context, "js/old_common_functions.js", ["to_pretty_float"]);
	load(context, "js/html.js", ["to_pretty_fraction"]);
	for (const [chance, denominator] of [
		[1, "1"],
		[0.1, "10"],
		[0.01, "100"],
		[1 / 1000000, "1M"],
		[1 / 1000000000, "1B"],
	]) {
		assert.equal(context.to_pretty_fraction(chance).replace(/<[^>]+>/g, ""), "1/" + denominator);
	}
	assert.equal(context.to_pretty_fraction(0.25).replace(/<[^>]+>/g, ""), "2.5/10");
});

test("cosmetic jars show only their own direct, nested and bonus drop sources", () => {
	const data = {
		items: { cxjar: {}, gift: { e: 1 }, wrong: { e: 1 } },
		drops: {
			monsters: { right: [[0.1, "cxjar", 1, "redhair"]], wrong: [[0.2, "cxjar", 1, "bluehair"]] },
			maps: {},
			gift: [[1, "open", "inside"]],
			inside: [[1, "gold"]],
			inside_bonus: [[0.5, "cxjar", 1, "redhair"]],
			wrong: [[1, "cxjar", 1, "bluehair"]],
		},
	};
	const right = render("cxjar", data, "redhair");
	assert.match(right.html, /smart_smart_move\("monster","right"\)/);
	assert.doesNotMatch(right.html, /"monster","wrong"/);
	assert.deepEqual(right.sources, [{ name: "gift", level: 0 }]);
	const generic = render("cxjar", data);
	assert.match(generic.html, /"monster","wrong"/);
	assert.equal(generic.sources.length, 2);
});

test("home-server drops appear with their restriction and correct table chance", () => {
	const data = {
		items: { prize: {} },
		drops: { monsters: { boss: [[0.01, "prize"]] }, monsters_home_server: { boss: [[0.2, "prize"]] }, maps: {} },
	};
	const { html } = render("prize", data);
	assert.match(html, /odds:0.01/);
	assert.match(html, /odds:0.2/);
	assert.match(html, /Home Server Drops/i);
});

test("recipes whose names differ from their output still appear in item INFO", () => {
	const { html } = render(
		"cxjar",
		{
			craft: { makeawishjar: { output: { name: "cxjar", data: "makeawish" }, items: [[1, "candy0"]], cost: 100 } },
		},
		"makeawish",
	);
	assert.match(html, /show_recipe\("makeawishjar"\)/);
	assert.match(html, /smart_smart_move\("npc","craftsman"\)/);
});

test("gathered items name their skill and map without repeating zones on the same map", () => {
	const zone = {
		type: "fishing",
		drop: "pond",
		polygon: [
			[0, 0],
			[10, 0],
			[10, 10],
		],
	};
	const { html, sources } = render("fish", {
		items: { fish: {}, rod: { skin: "rod" } },
		skills: { fishing: { name: "Fishing" } },
		maps: { main: { name: "Mainland", zones: [zone, zone] } },
		drops: { monsters: {}, maps: {}, pond: [[1, "fish"]] },
	});
	assert.match(html, /Fishing/);
	assert.equal((html.match(/render_travel\("main"\)/g) || []).length, 1);
	assert.deepEqual(sources, [{ name: "rod" }]);
});
