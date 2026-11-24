"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const repository = path.resolve(__dirname, "../..");
const fakePixiPath = path.join(repository, "js/pixi/fake/pixi.min.js");
const gamePath = path.join(repository, "js/game.js");

test("headless skin changes and walking never look up textures or construct graphics", () => {
	const { load } = require("./helpers/server_vm");
	const c = vm.createContext({
		no_graphics: true,
		XYWH: { old: [], snow_angel: [], naked: [] },
		asp_skip: {},
		current_map: "main",
		current_in: "main",
	});
	vm.runInContext(fs.readFileSync(fakePixiPath, "utf8"), c);
	for (const key of ["PIXI", "textures"])
		Object.defineProperty(c, key, {
			get() {
				throw Error("headless graphics access");
			},
		});
	load(c, "js/game.js", ["adopt_soft_properties"]);
	load(c, "js/functions.js", ["set_texture"]);
	const character = { type: "character", stype: "full", skin: "old" };
	for (const [skin, expected] of [
		["snow_angel", "snow_angel"],
		["unknown", "naked"],
		["old", "old"],
	]) {
		c.adopt_soft_properties(character, { skin });
		assert.equal(character.skin, expected);
		for (let frame = 0; frame < 3; frame++) assert.doesNotThrow(() => c.set_texture(character, frame, 1));
	}
});

test("pixel font loading and text entry points do not touch fake PIXI in no-graphics mode", async () => {
	const context = { no_graphics: true, mode: {}, console, document: { documentElement: { lang: "en" } } };
	context.window = context;
	vm.createContext(context);
	vm.runInContext(fs.readFileSync(fakePixiPath, "utf8"), context);
	const fakePixi = context.PIXI;
	Object.defineProperty(context, "PIXI", {
		get() {
			throw new Error("Headless text touched PIXI");
		},
	});
	vm.runInContext(fs.readFileSync(path.join(repository, "js/pixel_fonts.js"), "utf8"), context);
	await context.pixel_fonts.load("مرحبا ผู้ใช้");
	const source = fs.readFileSync(path.join(repository, "js/functions.js"), "utf8");
	for (const name of ["add_name_tag", "add_name_tag_old", "test_bitmap", "d_text", "d_text_new"]) {
		const start = source.indexOf("function " + name + "(");
		const end = source.indexOf("\nfunction ", start + 1);
		vm.runInContext(source.slice(start, end), context);
		assert.doesNotThrow(() => context[name]("مرحبا ผู้ใช้", {}, {}), name);
	}
	assert.equal(fakePixi.Text.prototype.pixel_fonts, undefined);
});

test("asset loading shares one resource across animation aliases and asset groups", () => {
	const source = fs.readFileSync(gamePath, "utf8");
	const start = source.indexOf("loader = PIXI.loader;");
	const queue = source.slice(start, source.indexOf("\n\tgprocess_game_data();", start));
	const added = [],
		resources = {};
	const context = {
		no_graphics: false,
		window: {},
		PIXI: {
			loader: {
				resources,
				on() {},
				add(file) {
					assert(!resources[file], "duplicate resource: " + file);
					resources[file] = { url: file };
					added.push(file);
				},
			},
		},
		on_load_progress() {},
		url_factory: (file) => (file.startsWith("cdn:") ? file : "cdn:" + file),
	};
	vm.createContext(context);
	vm.runInContext(fs.readFileSync(path.join(repository, "design/animations.js"), "utf8"), context);
	const shared = context.animations.success.file;
	assert.equal(context.animations.merrit_bonus.file, shared);
	context.G = {
		animations: context.animations,
		tilesets: { shared: { file: shared } },
		sprites: { shared: { file: shared }, skipped: { file: "skip.png", skip: true } },
		imagesets: {
			shared: { file: shared, load: true },
			skipped: { file: "skip.png" },
			unique: { file: "unique.png", load: true },
		},
	};
	vm.runInContext(queue, context);
	assert.equal(context.PIXI.loader.concurrency, 64);
	assert.equal(added.filter((file) => file === "cdn:" + shared).length, 1);
	assert(added.includes("cdn:unique.png"));
	assert(!added.includes("cdn:skip.png"));
	assert.equal(context.G.animations.success.file, context.G.animations.merrit_bonus.file);
	const count = added.length;
	vm.runInContext(queue, context);
	assert.equal(added.length, count, "already registered resources are reused");
	vm.runInContext(fs.readFileSync(fakePixiPath, "utf8"), context);
	context.no_graphics = true;
	Object.defineProperty(context.PIXI.loader, "concurrency", {
		set() {
			throw new Error("Headless loader concurrency changed");
		},
	});
	assert.doesNotThrow(() => vm.runInContext(queue, context), "fake loader has no resource registry");
});

test("fake PIXI Graphics is non-blocking and warns only once", () => {
	let alerts = 0;
	let warnings = 0;
	const context = {
		alert() {
			alerts += 1;
		},
		console: {
			warn() {
				warnings += 1;
			},
		},
	};
	vm.createContext(context);
	const source = fs.readFileSync(fakePixiPath, "utf8");
	vm.runInContext(source, context, { filename: fakePixiPath });

	const first = new context.PIXI.Graphics();
	const second = new context.PIXI.Graphics();
	assert.equal(alerts, 0);
	assert.equal(warnings, 1);
	assert.equal(first.beginFill().drawRect().endFill(), first);
	assert.equal(second.lineStyle().moveTo().lineTo(), second);
});

test("socket-driven visual entry points guard no-graphics mode before drawing", () => {
	const source = fs.readFileSync(gamePath, "utf8");
	const required = [
		"cosmetic_emote_targeted_start",
		"play_cosmetic_emote",
		"paladin_support_animation",
		"paladin_shield_hit_feedback",
		"paladin_shield_reaction",
		"item_upgrade_glow",
		"animate_shield_slam",
		"update_shield_slam_item",
	];
	const optional = ["citizen_draw_route_marks", "citizen_draw_repair", "citizen_draw_lamp"];
	const guarded = required.concat(optional.filter((name) => source.includes("function " + name + "(")));
	for (const name of guarded) {
		const declaration = "function " + name + "(";
		const start = source.indexOf(declaration);
		assert.notEqual(start, -1, name + " is missing");
		const body = source.indexOf("{", start + declaration.length);
		assert.match(
			source.slice(body + 1, body + 80),
			/^\s*if \(no_graphics\) return;/,
			name + " must guard before doing visual work",
		);
	}
});

test("shield hit reactions are harmless with fake PIXI and expire without removing other filters", () => {
	const source = fs.readFileSync(gamePath, "utf8");
	const context = { no_graphics: true, console: { warn() {} } };
	vm.createContext(context);
	vm.runInContext(fs.readFileSync(fakePixiPath, "utf8"), context);
	vm.runInContext(
		source.slice(source.indexOf("function paladin_shield_hit_feedback("), source.indexOf("function update_filters(")),
		context,
	);
	context.paladin_shield_hit_feedback({ damage: 100, shield_reaction: "aether_shield" }, {});
	context.paladin_shield_reaction({}, "mshield");
	let now = 1000;
	Object.assign(context, { no_graphics: false, Date: { now: () => now }, Math });
	context.PIXI = {
		filters: {
			GlowFilter: function (distance, strength, inner, color) {
				Object.assign(this, { distance, outerStrength: strength, inner, color });
			},
		},
	};
	vm.runInContext(
		source.slice(source.indexOf("function update_filters("), source.indexOf("function stop_filter(")),
		context,
	);
	const stopStart = source.indexOf("function stop_filter(");
	vm.runInContext(source.slice(stopStart, source.indexOf("\nfunction ", stopStart + 1)), context);
	const existing = { name: "equipment" };
	const sprite = { filter_list: [existing], filters: [existing], s: {} };
	context.paladin_shield_reaction(sprite, "mshield");
	const filter = sprite.filter_shield_hit;
	assert.equal(filter.outerStrength, 0.35);
	assert.equal(filter.distance, 2);
	assert.equal(filter.color, 0x75a7df);
	context.paladin_shield_reaction(sprite, "mshield");
	assert.equal(sprite.filter_list.length, 2, "rapid hits reuse the existing reaction");
	now += 60;
	context.update_filters(sprite);
	assert.equal(filter.outerStrength, 0.175);
	now += 61;
	context.update_filters(sprite);
	assert.equal(sprite.filter_shield_hit, undefined);
	assert.deepEqual(sprite.filter_list, [existing]);
	context.paladin_shield_reaction(sprite, "aether_shield");
	assert.equal(sprite.filter_shield_hit.color, 0xab91db);
});

const HALLOWEEN_EFFECTS = [
	"halloween_witch_npc",
	"halloween_cloud",
	"trick_or_treat_effect",
	"witch_cipher_effect",
	"witch_parcel_effect",
	"graveyard_effect",
	"halloween_event_effect",
];

// The Witching Season's socket-driven effects with recording stubs: what each one plays and draws.
function halloween_effects_context(extra) {
	const { read, extract } = require("./helpers/server_vm");
	const design = require("./helpers/design");
	const calls = [],
		timers = [];
	const record = (name) =>
		function () {
			calls.push([name, ...arguments]);
		};
	const c = vm.createContext(
		Object.assign(
			{
				no_graphics: false,
				no_html: false,
				current_map: "halloween",
				G: { events: design.events, items: design.items },
				get_npc: (id) => (id == "witch" ? { npc: "witch", real_x: 858, real_y: -160 } : null),
				character: { real_x: 0, real_y: 0 },
				get_player: (name) => ({ name, me: name == "Witchling" }),
				get_x: (e) => e.real_x,
				get_y: (e) => e.real_y,
				point_distance: (x1, y1, x2, y2) => Math.hypot(x1 - x2, y1 - y2),
				phrase: (id) => id,
				draw_timeout: (f, ms) => timers.push([ms, f]),
				// Timers set by timers (a cloud's puffs) run too
				run_timers() {
					while (timers.length)
						timers
							.splice(0)
							.sort((a, b) => a[0] - b[0])
							.forEach(([, f]) => f());
				},
				calls,
			},
			Object.fromEntries(
				[
					"sfx",
					"assassin_smoke",
					"map_animation",
					"start_animation",
					"d_text",
					"confetti_shower",
					"v_shake",
					"v_shake_i",
				].map((name) => [name, record(name)]),
			),
			extra,
		),
	);
	vm.runInContext(HALLOWEEN_EFFECTS.map((name) => extract(read("js/witch_cipher.js"), name)).join("\n"), c);
	return c;
}

test("headless Halloween effects return before any sound or graphics", () => {
	const c = halloween_effects_context({ no_graphics: true });
	for (const key of ["PIXI", "textures"])
		Object.defineProperty(c, key, {
			get() {
				throw Error("headless graphics access");
			},
		});
	c.trick_or_treat_effect({ door: 0, name: "Witchling", treat: "candy1" });
	c.trick_or_treat_effect({ door: 0, name: "Witchling", trick: "ghost", parcel: true });
	c.witch_cipher_effect({ name: "Witchling", right: 5, cracked: true });
	c.witch_parcel_effect();
	c.current_map = "spookytown";
	c.graveyard_effect({ stage: "gargoyle" });
	c.halloween_event_effect({ name: "horseman", map: "spookytown", x: 0, y: 0 });
	c.run_timers();
	assert.deepEqual(c.calls, []);
});

test("a knock, the Witch's cauldron and Graveyard Rising play their sounds and effects", () => {
	const c = halloween_effects_context();
	const door = c.G.events.trickortreat.doors[0];
	const names = () =>
		c.calls
			.splice(0)
			.map((call) =>
				call[0] == "sfx" ? "sfx " + call[1] : call[0] == "assassin_smoke" ? "smoke " + call[3] : call[0],
			);
	// A treat: the knock first, then the door answers and the treat flies to the knocker
	c.trick_or_treat_effect({ door: 0, name: "Witchling", treat: "candy1" });
	assert.deepEqual(c.calls[0], ["sfx", "halloween_knock", door[1], door[2]]);
	c.run_timers();
	assert.deepEqual(names(), [
		"sfx halloween_knock",
		"smoke crackle",
		"smoke crackle",
		"sfx halloween_treat",
		"map_animation",
		"d_text",
		"smoke confetti",
		"smoke confetti",
		"smoke confetti",
		"smoke confetti",
	]);
	c.trick_or_treat_effect({ door: 0, name: "Witchling", treat: "candy1" });
	c.run_timers();
	const flight = c.calls.find((call) => call[0] == "map_animation");
	assert.equal(flight[1], c.G.items.candy1.skin);
	assert.equal(flight[2].item, true);
	assert.equal(flight[2].target.name, "Witchling");
	c.calls.splice(0);
	// A trick: a Ghost floats out in blue, Boo! shakes the knocker; a stamp's Parcel brings confetti
	c.trick_or_treat_effect({ door: 0, name: "Witchling", trick: "ghost", parcel: true });
	c.run_timers();
	assert.deepEqual(names(), [
		"sfx halloween_knock",
		"smoke crackle",
		"smoke crackle",
		"sfx halloween_boo",
		"d_text",
		"v_shake_i",
		"v_shake",
		"confetti_shower",
		"smoke explode_c",
		"smoke explode_c",
		"smoke explode_c",
		"smoke explode_c",
	]);
	// A door on another map stays quiet
	c.trick_or_treat_effect({ door: 2, name: "Witchling", treat: "candy1" });
	c.run_timers();
	assert.deepEqual(c.calls, []);
	// The cauldron: bubbles for a mix, a fanfare and confetti for a crack
	c.witch_cipher_effect({ name: "Witchling", right: 2, cracked: false });
	c.run_timers();
	assert.deepEqual(names(), [
		"sfx halloween_brew",
		"start_animation",
		"d_text",
		"smoke explode_b",
		"smoke explode_b",
		"smoke explode_b",
	]);
	c.witch_cipher_effect({ name: "Witchling", right: 5, cracked: true });
	c.run_timers();
	assert.deepEqual(names(), [
		"sfx halloween_brew",
		"start_animation",
		"d_text",
		"confetti_shower",
		"smoke explode_b",
		"smoke explode_b",
		"smoke explode_b",
		"sfx halloween_cracked",
	]);
	c.witch_parcel_effect();
	assert.deepEqual(names(), ["sfx open", "start_animation"]);
	// Graveyard Rising, heard and seen in Spooky Town only
	c.graveyard_effect({ stage: "wave" });
	assert.deepEqual(c.calls, []);
	c.current_map = "spookytown";
	c.graveyard_effect({ stage: "wave" });
	assert.deepEqual(names(), ["sfx halloween_rise"]);
	c.character = { real_x: c.G.events.graveyard.gargoyle[0], real_y: c.G.events.graveyard.gargoyle[1] + 100 };
	c.graveyard_effect({ stage: "gargoyle" });
	c.run_timers();
	assert.deepEqual(names(), ["sfx halloween_stone", "v_shake"].concat(Array(10).fill("smoke explode_up")));
	// Event starts: a short motif for everyone, and smoke where the Horseman rides out
	c.halloween_event_effect({ name: "horseman", map: "spookytown", x: 10, y: 20 });
	c.run_timers();
	assert.deepEqual(names(), ["sfx halloween_spooky"].concat(Array(6).fill("smoke explode_b")));
	c.halloween_event_effect({ name: "graveyard", map: "spookytown", x: 0, y: 0 });
	assert.deepEqual(names(), ["sfx halloween_spooky"]);
});

// Reindeer Rescue's socket-driven and per-frame effects (js/reindeer_rescue.js) with recording stubs.
const REINDEER_EFFECTS = [
	"reindeer_rescue_monster",
	"reindeer_warmth",
	"reindeer_thaw",
	"reindeer_shiver",
	"reindeer_heal_fx",
	"reindeer_ring",
	"reindeer_cracks",
	"reindeer_effect",
	"reindeer_trail",
	"reindeer_takeoff",
];
function reindeer_effects_context(extra) {
	const { read, extract } = require("./helpers/server_vm");
	const design = require("./helpers/design");
	const calls = [],
		timers = [];
	const record = (name) =>
		function () {
			calls.push([name, ...arguments]);
		};
	const reindeer = {
		id: "rudolph1",
		type: "monster",
		mtype: "rudolph",
		hp: 320000,
		max_hp: 4000000,
		real_x: 1242,
		real_y: -1520,
		real_alpha: 1,
	};
	const c = vm.createContext(
		Object.assign(
			{
				no_graphics: false,
				no_html: false,
				G: { monsters: design.monsters },
				reindeer,
				get_entity: (id) => (id == reindeer.id ? reindeer : null),
				is_hidden: () => false,
				use_layers: false,
				player_layer: {},
				current_map: "winterland",
				// trail sparkles: plain objects standing in for PIXI sprites
				new_sprite(skin, stype) {
					const sprite = { skin, stype, alpha: 1, anchor: { set() {} } };
					calls.push(["new_sprite", skin, stype, sprite]);
					return sprite;
				},
				map: { addChild: (sprite) => calls.push(["addChild", sprite]) },
				round: Math.round,
				draw_timeout: (f, ms) => timers.push([ms, f]),
				run_timers() {
					while (timers.length)
						timers
							.splice(0)
							.sort((a, b) => a[0] - b[0])
							.forEach(([, f]) => f());
				},
				calls,
			},
			Object.fromEntries(
				[
					"sfx",
					"assassin_smoke",
					"start_animation",
					"confetti_shower",
					"firecrackers",
					"update_sprite",
					"destroy_sprite",
					"regather_filters",
					"set_texture",
				].map((name) => [name, record(name)]),
			),
			extra,
		),
	);
	const source = read("js/reindeer_rescue.js");
	vm.runInContext(
		source.match(/^var reindeer_\w+ = .*;$/gm).join("\n") +
			"\n" +
			REINDEER_EFFECTS.map((name) => extract(source, name)).join("\n"),
		c,
	);
	return c;
}

test("headless Reindeer Rescue effects return before any sound or graphics", () => {
	const c = reindeer_effects_context({ no_graphics: true });
	for (const key of ["PIXI", "textures"])
		Object.defineProperty(c, key, {
			get() {
				throw Error("headless graphics access");
			},
		});
	for (const stage of ["hurt", "warmer", "healed"])
		c.reindeer_effect({ type: "reindeer", stage, id: "rudolph1", quarter: 2, x: 1242, y: -1520 });
	c.reindeer_thaw(c.reindeer);
	c.reindeer_shiver(c.reindeer);
	c.reindeer_heal_fx(c.reindeer);
	c.reindeer_ring(1242, -1520, 30, 12, "crackle");
	c.reindeer_cracks(1242, -1520, 6);
	c.reindeer_trail(1242, -1600, "crackle", -1521);
	c.reindeer_takeoff(c.reindeer, 1)();
	c.run_timers();
	assert.deepEqual(c.calls, []);
	assert.equal(c.reindeer.cfilter_reindeer, undefined);
	assert.equal(c.reindeer.real_y, -1520);
});

test("the frozen Reindeer thaws from icy blue, cracks its ice each quarter and leaps into the sky when healed", () => {
	class ColorMatrixFilter {
		constructor() {
			this.matrix = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];
		}
	}
	const c = reindeer_effects_context({
		Math: Object.assign(Object.create(Math), { random: () => 0 }),
		PIXI: { filters: { ColorMatrixFilter } },
	});
	const json = (value) => JSON.stringify(Array.from(value));
	const names = (calls) =>
		calls.map((call) => [call[0], ...call.slice(1).filter((arg) => typeof arg == "string")].join(" "));

	// frozen solid: the frost matrix through the entity's own filter list; it shivers and sheds flakes
	c.reindeer.hp = c.reindeer.max_hp * 0.05;
	c.reindeer_thaw(c.reindeer);
	assert.equal(json(c.reindeer.cfilter_reindeer.matrix), json(vm.runInContext("reindeer_frost_matrix", c)));
	assert.deepEqual(names(c.calls), ["regather_filters", "assassin_smoke snowflake"]);
	assert.equal(c.reindeer.shaking, true);
	c.run_timers();
	assert.equal(c.reindeer.real_x, 1242, "a shiver ends where it started");
	assert.equal(c.reindeer.shaking, undefined);

	// half healed: half thawed; fully healed: its own colors
	c.reindeer.hp = c.reindeer.max_hp / 2;
	c.reindeer_thaw(c.reindeer);
	assert.ok(c.reindeer.cfilter_reindeer.matrix[0] > 0.6 && c.reindeer.cfilter_reindeer.matrix[0] < 0.7);
	c.reindeer.hp = c.reindeer.max_hp;
	c.reindeer_thaw(c.reindeer);
	assert.equal(json(c.reindeer.cfilter_reindeer.matrix), json(vm.runInContext("reindeer_identity_matrix", c)));

	c.calls.length = 0;
	c.reindeer_heal_fx(c.reindeer);
	assert.deepEqual(names(c.calls), ["assassin_smoke crackle", "assassin_smoke crackle"]);

	// it arrives a moment after its flurry, so the arrival effect uses the event's position
	c.calls.length = 0;
	c.reindeer_effect({ type: "reindeer", stage: "hurt", id: "not_here_yet", x: 100, y: 200 });
	assert.deepEqual(c.calls[0], ["sfx", "whoosh", 100, 200]);
	c.run_timers();
	assert.equal(names(c.calls).filter((name) => name == "assassin_smoke snowflake").length, 22);
	c.calls.length = 0;
	c.reindeer_effect({ type: "reindeer", stage: "hurt", id: "not_here_yet" });
	c.run_timers();
	assert.deepEqual(c.calls, []);

	c.reindeer_effect({ type: "reindeer", stage: "warmer", id: "rudolph1", quarter: 2 });
	assert.deepEqual(names(c.calls), ["sfx reflect", "firecrackers"]);
	c.run_timers();
	assert.equal(names(c.calls).filter((name) => name == "assassin_smoke crackle").length, 10);
	assert.equal(names(c.calls).filter((name) => name == "assassin_smoke icecrack").length, 3);

	c.calls.length = 0;
	c.reindeer_effect({ type: "reindeer", stage: "healed", id: "rudolph1", x: 1242, y: -1520 });
	assert.deepEqual(names(c.calls), ["sfx level_up", "confetti_shower", "firecrackers"]);
	c.run_timers();
	assert.equal(names(c.calls).filter((name) => name == "assassin_smoke icecrack").length, 6);
	assert.equal(names(c.calls).filter((name) => name == "assassin_smoke snowball_hit").length, 12);
	assert.equal(names(c.calls).filter((name) => name == "firecrackers").length, 3);

	c.calls.length = 0;
	const x = c.reindeer.real_x,
		y = c.reindeer.real_y,
		order = -c.reindeer.real_y + (c.reindeer.y_disp || 0);
	c.reindeer_takeoff(c.reindeer, 1)();
	// two hops facing the camp, then it turns right and gallops
	c.run_timers();
	assert.equal(c.reindeer.direction, 2, "it faces where it flies");
	assert.equal(c.reindeer.entity_motion, true, "its legs run through the walk cycle");
	assert.equal(c.reindeer.cfilter_reindeer, undefined, "the frost is gone as it leaps");
	assert.ok(c.reindeer.real_y < y - 200, "it rises into the sky");
	assert.ok(c.reindeer.real_x > x + 80, "in an arc");
	assert.ok(
		Math.abs(-c.reindeer.real_y + c.reindeer.y_disp - order) < 1e-9,
		"it keeps its draw order while it flies over the camp",
	);
	assert.equal(c.reindeer.real_alpha, 0);
	assert.equal(c.calls.filter((call) => call[0] == "destroy_sprite" && call[1] === c.reindeer).length, 1);
	// the trail: two golden glints every step and a snowflake every other, each left in the sky, drawn over the camp, then removed
	const trail = c.calls.filter((call) => call[0] == "new_sprite").map((call) => call[3]);
	assert.equal(trail.filter((sprite) => sprite.skin == "crackle").length, 172);
	assert.equal(trail.filter((sprite) => sprite.skin == "snowflake").length, 43);
	assert.ok(
		trail.every((sprite) => Math.abs(sprite.real_y - (y - 1)) < 1e-6),
		"trail sparkles sort with the Reindeer's ground spot",
	);
	assert.ok(
		trail.every((sprite) => sprite.alpha <= 0.1 + 1e-9),
		"each sparkle has faded by the time it is removed",
	);
	for (const sprite of trail)
		assert.equal(c.calls.filter((call) => call[0] == "destroy_sprite" && call[1] === sprite).length, 1);
	assert.ok(Math.min(...trail.map((sprite) => sprite.y)) < y - 150, "the trail follows it up into the sky");
});

test("the Reindeer guide shows the frozen and half-thawed coats with the client's own frost colors", () => {
	const { read } = require("./helpers/server_vm");
	const c = reindeer_effects_context();
	const html = read("docs/guide/event-reindeer.html");
	const shown = Object.fromEntries(
		[...html.matchAll(/<filter id="([\w-]+)"[^>]*><feColorMatrix type="matrix" values="([^"]+)"/g)].map((m) => [
			m[1],
			m[2],
		]),
	);
	for (const [id, hp] of [
		["reindeer-frozen", 0.08],
		["reindeer-thawing", 0.5],
	]) {
		const warmth = c.reindeer_warmth({ hp, max_hp: 1 });
		const matrix = vm
			.runInContext("reindeer_frost_matrix", c)
			.map((v, i) => +(v + (vm.runInContext("reindeer_identity_matrix", c)[i] - v) * warmth).toFixed(4));
		assert.equal(shown[id], matrix.join(" "), id);
	}
});
