"use strict";

// Intervene, Command and Pull through the real skill socket handler, with the real helpers it calls (target_player,
// stop_pursuit, calculate_monster_stats, add_condition, consume_mp, consume_skill, is_same, cave_hostile) and the
// loaded game definitions.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { DueQueue } = require("../logic/due_queue.js");
const root = path.resolve(__dirname, "../..");
const G = require("./helpers/design");
const serverVm = require("./helpers/server_vm");
const source = fs.readFileSync(path.join(root, "node/server.js"), "utf8");
const functions = fs.readFileSync(path.join(root, "node/server_functions.js"), "utf8");
const common = fs.readFileSync(path.join(root, "js/old_common_functions.js"), "utf8");
// The runtime's derived monster fields, such as the chase speed `charge` (maps load without geometry here).
G.geometry = {};
G.T = {};
G.can_buy = {};
G.process_game_data();

const plain = (value) => JSON.parse(JSON.stringify(value)); // values from the game's VM realm

function definition(text, name) {
	const start = text.indexOf(`function ${name}(`);
	assert.ok(start >= 0, name);
	return text.slice(start, text.indexOf("\nfunction ", start + 1));
}

function harness() {
	const events = [];
	const handlers = {};
	const socket = {
		id: "paladin",
		emit: (name, data) => events.push({ name, data }),
		on: (name, fn) => {
			handlers[name] = fn;
		},
	};
	const context = {
		G: JSON.parse(JSON.stringify(G, (key, value) => (key === "G" || key === "global" ? undefined : value))),
		Math: Object.assign(Object.create(Math), { random: () => 0.5 }),
		socket,
		players: {},
		name_to_id: {},
		id_to_id: {},
		instances: { main: { monsters: {}, players: {} } },
		mode: {},
		B: { max_vision: 1000 },
		E: { schedule: { night: false } },
		Dev: true,
		Place: "server",
		projectiles: {},
		projectiles_due: new DueQueue(),
		now: 100000,
		is_disabled: () => false,
		is_silenced: () => false,
		is_invis: () => false,
		is_in_pvp: () => false,
		is_array: Array.isArray,
		is_string: (value) => typeof value === "string",
		in_arr: (value, array) => array.includes(value),
		min: Math.min,
		max: Math.max,
		abs: Math.abs,
		round: Math.round,
		ceil: Math.ceil,
		distance: (a, b) => (a.in !== b.in ? 99999999 : Math.hypot(a.x - b.x, a.y - b.y)),
		future_ms: (ms = 0) => context.now + ms,
		mssince: (time) => context.now - time,
		server_log() {},
		disappearing_text() {},
		resends: [],
		resend: (entity, mode) => context.resends.push([entity.name, mode]),
		xy_emit: (entity, name, data) => events.push({ name, data }),
		fail_response: (response, place, data) =>
			events.push({ name: "failure", data: Object.assign({ response, place }, data) }),
		monster_abilities: { interrupt() {} },
	};
	vm.createContext(context);
	vm.runInContext(fs.readFileSync(path.join(root, "node/logic/cavalry.js"), "utf8"), context);
	serverVm.load(context, "node/logic/cave_of_many_dreams.js", ["cave_hostile"]);
	vm.runInContext(source.slice(source.indexOf("var stat_to_attr ="), source.indexOf("function apply_stats")), context);
	for (const name of [
		"apply_stats",
		"calculate_common_stats",
		"calculate_monster_stats",
		"skill_offhand_matches",
		"paladin_victim",
		"paladin_can_take",
		"paladin_take",
		"target_player",
		"stop_pursuit",
		"increase_targets",
		"reduce_targets",
		"add_pdps",
	])
		vm.runInContext(definition(source, name), context);
	for (const name of ["consume_mp", "consume_skill", "is_same", "add_condition", "get_player"])
		vm.runInContext(definition(functions, name), context);
	for (const name of ["recalculate_vxy", "future_s"]) vm.runInContext(definition(common, name), context);
	const start = source.indexOf('socket.on("skill",');
	vm.runInContext(source.slice(start, source.indexOf('socket.on("click",', start)), context);

	const player = (name, extra = {}) => {
		const entity = {
			id: name,
			name,
			type: "paladin",
			is_player: true,
			level: 75,
			hp: 10000,
			max_hp: 10000,
			mp: 5000,
			max_mp: 5000,
			attack: 500,
			attack_ms: 1000,
			armor: 300,
			resistance: 200,
			slots: {},
			s: {},
			a: {},
			p: {},
			last: {},
			x: 0,
			y: 0,
			map: "main",
			in: "main",
			range: 50,
			xrange: 0,
			party: "Heroes",
			targets: 0,
			targets_p: 0,
			targets_m: 0,
			targets_u: 0,
			pdps: 0,
			hitchhikers: [],
			socket: { emit() {} },
			...extra,
		};
		context.players[name] = entity;
		context.name_to_id[name] = name;
		context.id_to_id[name] = name;
		context.instances.main.players[name] = entity;
		return entity;
	};
	let ids = 0;
	const monster = (type, x, y, target, extra = {}) => {
		const def = context.G.monsters[type];
		const entity = {
			id: String(++ids),
			type,
			is_monster: true,
			level: 1,
			hp: def.hp,
			max_hp: def.hp,
			x,
			y,
			map: "main",
			in: "main",
			target: target || null,
			s: {},
			last: {},
			damage_type: def.damage_type,
			...extra,
		};
		context.instances.main.monsters[entity.id] = entity;
		context.calculate_monster_stats(entity);
		return entity;
	};
	const paladin = player("Paladin", { socket });
	context.players.paladin = paladin; // the socket's own character
	return {
		context,
		events,
		paladin,
		player,
		monster,
		cast: (name, id) => handlers.skill(id === undefined ? { name } : { name, id }),
		failure: () => plain(events.filter((event) => event.name === "failure").at(-1)),
		response: () => plain(events.filter((event) => event.name === "game_response").at(-1)),
		ui: (type) => plain(events.filter((event) => event.name === "ui" && event.data.type === type).at(-1)),
		growls: () =>
			events.filter((event) => event.name === "ui" && event.data.type === "disengage").map((event) => event.data.cause),
	};
}

test("the skills, conditions, items and recipes load as approved", () => {
	assert.deepEqual(
		["intervene", "command", "pull"].map((id) => [
			id,
			G.skills[id].level,
			G.skills[id].mp,
			G.skills[id].cooldown,
			G.skills[id].range,
		]),
		[
			["intervene", 60, 400, 8000, 240],
			["command", 60, 300, 5000, 240],
			["pull", 70, 800, 10000, 320],
		],
	);
	assert.deepEqual(plain(G.skills.command.slot), [["mainhand", "verdicthammer"]]);
	assert.deepEqual(plain(G.skills.pull.slot), [["offhand", "lodestaraegis"]]);
	assert.equal(G.items.verdicthammer.ability, "command");
	assert.equal(G.items.lodestaraegis.ability, "pull");
	// Neither a buff nor a debuff: Status Resistance cannot shorten Compelled and Purify ignores it.
	assert.equal(G.conditions.compelled.buff, undefined);
	assert.equal(G.conditions.compelled.debuff, undefined);
	assert.equal(G.conditions.compelled.cleansable, undefined);
	assert.equal(G.conditions.warded.buff, true);
	// The weapon loop puts Verdict Hammer on the Tier 2.5 mace line inside Tier 3 grades: softer than a Hammer.
	assert.equal(G.items.verdicthammer.attack, 29);
	assert.equal(G.items.verdicthammer.upgrade.attack, 5.65);
	assert.equal(G.items.hammer.attack, 32);
	assert.deepEqual(plain(G.items.verdicthammer.grades), plain(G.items.hammer.grades));
	assert.deepEqual(plain(G.items.lodestaraegis.grades), plain(G.items.dawnwardaegis.grades));
	assert.equal(G.items.lodestaraegis.armor, G.items.dawnwardaegis.armor);
	assert.equal(G.items.lodestaraegis.resistance, G.items.dawnwardaegis.resistance);
	// Craft only: kept out of the Glitch boxes.
	for (const pool of ["glitch", "lglitch"]) {
		const names = JSON.stringify(G.drops[pool]);
		assert.ok(!names.includes("verdicthammer") && !names.includes("lodestaraegis"), pool);
	}
	assert.deepEqual(plain(G.craft.verdicthammer), {
		items: [
			[1, "hammer", 0],
			[40, "sstinger"],
			[1, "goldingot"],
		],
		cost: 1200000,
	});
	assert.deepEqual(plain(G.craft.lodestaraegis), {
		items: [
			[1, "shield", 6],
			[2, "platinumnugget"],
			[20, "ijx"],
		],
		cost: 2000000,
	});
});

test("Intervene takes the 3 hardest-hitting attackers off a friend and wards them", () => {
	const h = harness();
	const ally = h.player("Mage", { type: "mage", x: 100 });
	// Attack 5, 100, 50, 24: the Goo is the one left on the friend, whatever order they arrived in.
	const attackers = [
		h.monster("goo", 120, -10, "Mage"),
		h.monster("scorpion", 140, 0, "Mage"),
		h.monster("bat", 150, 0, "Mage"),
		h.monster("crab", 130, 10, "Mage"),
	];
	ally.targets = 4;
	const order = attackers.slice().sort((a, b) => b.attack - a.attack);
	h.cast("intervene", "Mage");
	const result = h.response().data;
	assert.equal(result.success, true);
	assert.equal(result.target, "Mage");
	assert.deepEqual(
		result.ids,
		order.slice(0, 3).map((m) => m.id),
	);
	for (const taken of order.slice(0, 3)) {
		assert.equal(taken.target, "Paladin");
		assert.equal(taken.s.compelled, undefined, "Intervene does not make them rush");
	}
	assert.equal(order[3].type, "goo");
	assert.equal(order[3].target, "Mage", "the fourth attacker stays on the friend");
	assert.equal(ally.s.warded.ms, 3000);
	assert.equal(ally.s.warded.f, "Paladin");
	assert.equal(h.paladin.mp, 4600, "400 MP, charged once");
	assert.equal(h.paladin.last.intervene, h.context.now);
	assert.equal(h.paladin.targets, 3);
	assert.equal(ally.targets, 1);
	assert.deepEqual(h.growls(), ["intervene redirect", "intervene redirect", "intervene redirect"]);
	assert.deepEqual(h.ui("intervene").data, { type: "intervene", name: "Paladin", to: "Mage", ids: result.ids });
	h.cast("intervene", "Mage");
	assert.equal(h.failure().data.response, "cooldown");
	assert.equal(h.paladin.mp, 4600);
});

test("Intervene wards a friend even with nothing on them, and refuses strangers, the dead and yourself", () => {
	const h = harness();
	const friend = h.player("Ranger", { type: "ranger", x: 100 });
	h.cast("intervene", "Ranger");
	assert.deepEqual(h.response().data.ids, []);
	assert.equal(friend.s.warded.ms, 3000);
	const g = harness();
	g.player("Stranger", { x: 100, party: "Others", owner: "someone-else" });
	g.monster("bat", 120, 0, "Stranger");
	g.cast("intervene", "Stranger");
	assert.equal(g.failure().data.response, "non_friendly_target");
	g.player("Ghost", { x: 100, rip: true });
	g.cast("intervene", "Ghost");
	assert.equal(g.failure().data.response, "non_friendly_target");
	g.cast("intervene", "Paladin");
	assert.equal(g.failure().data.response, "no_target");
	g.player("Far", { x: 300 });
	g.cast("intervene", "Far");
	assert.equal(g.failure().data.response, "too_far");
	assert.equal(g.paladin.mp, 5000);
	assert.equal(g.paladin.last.intervene, undefined);
});

test("Command turns an idle monster and makes it rush in at +40 Speed", () => {
	const h = harness();
	h.paladin.slots.mainhand = { name: "verdicthammer", level: 5 };
	const scorpion = h.monster("scorpion", 200, 0, null);
	assert.equal(scorpion.speed, G.monsters.scorpion.speed);
	h.cast("command", scorpion.id);
	assert.deepEqual(h.response().data, { response: "data", place: "command", success: true, ids: [scorpion.id] });
	assert.equal(scorpion.target, "Paladin");
	assert.equal(scorpion.s.compelled.ms, 2000);
	assert.equal(scorpion.speed, G.monsters.scorpion.charge + 40);
	assert.equal(h.paladin.mp, 4700);
	assert.equal(h.paladin.last.command, h.context.now);
	assert.deepEqual(h.ui("command").data, { type: "command", name: "Paladin", ids: [scorpion.id] });
	// When Compelled ends, the next stat pass drops the bonus.
	delete scorpion.s.compelled;
	h.context.calculate_monster_stats(scorpion);
	assert.equal(scorpion.speed, G.monsters.scorpion.charge);
	// At night every monster slows down, the rush included.
	const n = harness();
	n.context.E.schedule.night = true;
	n.paladin.slots.mainhand = { name: "verdicthammer" };
	const night = n.monster("scorpion", 200, 0, null);
	n.cast("command", night.id);
	assert.equal(night.speed, Math.ceil((G.monsters.scorpion.charge + 40) * 0.7));
});

test("Command takes a friend's monster, never a stranger's, and needs Verdict Hammer in the main hand", () => {
	const h = harness();
	h.paladin.slots.mainhand = { name: "verdicthammer" };
	h.player("Priest", { type: "priest", x: 150 });
	h.player("Stranger", { x: 150, party: "Others", owner: "someone-else" });
	const friends = h.monster("crab", 160, 0, "Priest");
	const strangers = h.monster("crab", 170, 0, "Stranger");
	h.cast("command", strangers.id);
	assert.equal(h.failure().data.response, "invalid_target");
	assert.equal(strangers.target, "Stranger");
	assert.equal(strangers.s.compelled, undefined);
	assert.equal(h.paladin.mp, 5000);
	h.cast("command", friends.id);
	assert.equal(friends.target, "Paladin");
	assert.ok(friends.s.compelled);
	assert.deepEqual(h.growls(), ["command redirect"]);
	const m = harness();
	m.paladin.slots.mainhand = { name: "hammer" };
	const idle = m.monster("crab", 100, 0, null);
	m.cast("command", idle.id);
	assert.equal(m.failure().data.response, "skill_cant_slot");
	m.paladin.slots.mainhand = { name: "verdicthammer" };
	m.cast("command", m.paladin.id);
	assert.equal(m.failure().data.response, "invalid_target", "Command only takes monsters");
	m.context.G.maps.main.safe = true;
	m.cast("command", idle.id);
	assert.equal(m.failure().data.response, "skill_cant_safe");
	assert.equal(idle.target, null);
	assert.equal(m.paladin.mp, 5000);
});

test("Pull takes every monster nearby that is on a friend, and leaves idle and strangers' ones", () => {
	const h = harness();
	h.paladin.slots.offhand = { name: "lodestaraegis", level: 4 };
	h.player("Mage", { type: "mage", x: 100 });
	h.player("Rogue", { type: "rogue", x: -100, party: "Heroes" });
	h.player("Twin", { type: "warrior", x: 60, party: null, owner: "same-account" });
	h.paladin.owner = "same-account";
	h.player("Stranger", { x: 0, y: 100, party: "Others", owner: "someone-else" });
	const onMage = h.monster("scorpion", 150, 0, "Mage");
	const onRogue = h.monster("bat", -150, 0, "Rogue");
	const onTwin = h.monster("crab", 90, 20, "Twin");
	const onMe = h.monster("crab", 30, 0, "Paladin");
	const idle = h.monster("snake", 50, 50, null);
	const onStranger = h.monster("bat", 0, 150, "Stranger");
	const tooFar = h.monster("bat", 500, 0, "Mage");
	h.cast("pull");
	const result = h.response().data;
	assert.deepEqual(result.ids.slice().sort(), [onMage.id, onRogue.id, onTwin.id].sort());
	for (const taken of [onMage, onRogue, onTwin]) {
		assert.equal(taken.target, "Paladin");
		assert.equal(taken.s.compelled.ms, 2000);
		assert.equal(taken.speed, G.monsters[taken.type].charge + 40);
	}
	assert.equal(onMe.s.compelled, undefined, "a monster already on the Paladin is not counted");
	assert.equal(idle.target, null);
	assert.equal(onStranger.target, "Stranger");
	assert.equal(tooFar.target, "Mage");
	assert.equal(h.paladin.mp, 4200, "800 MP, charged once for every monster taken");
	assert.equal(h.paladin.last.pull, h.context.now);
	assert.deepEqual(h.growls(), ["pull redirect", "pull redirect", "pull redirect"]);
	h.paladin.level = 69;
	h.context.now += 10000;
	h.cast("pull");
	assert.equal(h.failure().data.response, "no_level");
	h.paladin.level = 75;
	h.paladin.slots.offhand = { name: "shield" };
	h.cast("pull");
	assert.equal(h.failure().data.response, "skill_cant_slot");
	h.paladin.type = "warrior";
	h.paladin.slots.offhand = { name: "lodestaraegis" };
	h.cast("pull");
	assert.equal(h.failure().data.response, "skill_cant_use");
});

test("cave creatures follow the cave's own rules", () => {
	const h = harness();
	h.paladin.slots.mainhand = { name: "verdicthammer" };
	h.paladin.slots.offhand = { name: "lodestaraegis" };
	const ally = h.player("Mage", { type: "mage", x: 100 });
	const hunter = h.monster("bat", 140, 0, null, { zone_actor: { side: "predator", prey: ally } });
	const shy = h.monster("bat", 120, 0, null, { zone_actor: { side: "victim" } });
	h.cast("pull");
	assert.deepEqual(h.response().data.ids, [hunter.id]);
	assert.equal(hunter.zone_actor.prey, h.paladin, "it hunts the Paladin now");
	assert.ok(hunter.s.compelled);
	h.cast("command", shy.id);
	assert.equal(h.failure().data.response, "invalid_target", "a creature that would not hunt you cannot be commanded");
	assert.equal(shy.zone_actor.prey, undefined);
});

// The client's real "ui" socket handler (js/game.js), with the real start_emblem, d_line and d_text from js/functions.js
const clientGame = fs.readFileSync(path.join(root, "js/game.js"), "utf8");
const clientFunctions = fs.readFileSync(path.join(root, "js/functions.js"), "utf8");
function clientUi(overrides) {
	const entity = (id, extra) => Object.assign({ id, name: id, x: 0, y: 0, emblems: {} }, extra);
	const entities = {
		1: entity("1"),
		2: entity("2"),
		3: entity("3"),
		Vowhold: entity("Vowhold"),
		Lumenwick: entity("Lumenwick"),
	};
	const context = vm.createContext({
		console,
		Dev: false,
		mode: {},
		paused: false,
		d_lines: true,
		entities,
		character: entities.Vowhold,
		get_entity: (id) => entities[id],
		get_player: (name) => entities[name],
		in_arr: (value, array) => array.includes(value),
		draw_trigger: (f) => f(),
		call_code_function() {},
		cave_entry_animation() {},
		phrase: (id) => id,
		...overrides,
	});
	const start = clientGame.indexOf('\tsocket.on("ui", function (data) {');
	let handler;
	context.socket = { on: (name, fn) => (handler = fn) };
	vm.runInContext(clientGame.slice(start, clientGame.indexOf("\n\t});", start) + 5), context);
	return { handler, context };
}
const events = [
	{ type: "intervene", name: "Vowhold", to: "Lumenwick", ids: ["1", "2"] },
	{ type: "command", name: "Vowhold", ids: ["3"] },
	{ type: "pull", name: "Vowhold", ids: ["1", "2"] },
	{ id: "1", type: "disengage", event: true, cause: "intervene redirect" },
	{ id: "2", type: "disengage", event: true, cause: "command redirect" },
	{ id: "3", type: "disengage", event: true, cause: "pull redirect" },
];

test("headless clients take the three skills' events without building anything", () => {
	const { handler, context } = clientUi({ no_graphics: true });
	vm.runInContext(fs.readFileSync(path.join(root, "js/pixi/fake/pixi.min.js"), "utf8"), context);
	let built = 0;
	for (const name of Object.keys(context.PIXI)) {
		const Original = context.PIXI[name];
		if (typeof Original !== "function" || !/^[A-Z]/.test(name)) continue;
		context.PIXI[name] = new Proxy(Original, {
			construct: (target, args) => (built++, Reflect.construct(target, args)),
		});
	}
	for (const name of ["start_emblem", "d_line", "d_text"]) vm.runInContext(definition(clientFunctions, name), context);
	for (const data of events) handler(structuredClone(data));
	assert.equal(built, 0);
	vm.runInContext("new PIXI.Graphics()", context);
	assert.equal(built, 1, "the counter sees a real construction");
});

test("with graphics, each skill draws its gold lines and rings, and the monsters growl", () => {
	const calls = [];
	const { handler } = clientUi({
		no_graphics: false,
		start_emblem: (entity, name, args) => calls.push(["ring", entity.id, name, args.frames]),
		d_line: (from, to, args) => calls.push(["line", from.id, to.id, args.color]),
		d_text: (text, entity) => calls.push(["text", entity.id, text]),
	});
	for (const data of events) handler(structuredClone(data));
	assert.deepEqual(calls, [
		["line", "Vowhold", "1", "#E58619"],
		["ring", "1", "b1", 20],
		["line", "Vowhold", "2", "#E58619"],
		["ring", "2", "b1", 20],
		["ring", "Lumenwick", "c1", 50],
		["line", "Vowhold", "3", "#E58619"],
		["ring", "3", "b1", 33],
		["line", "Vowhold", "1", "#E58619"],
		["ring", "1", "b1", 33],
		["line", "Vowhold", "2", "#E58619"],
		["ring", "2", "b1", 33],
		["ring", "Vowhold", "b2", 10],
		["text", "1", "combat.absorb_growl"],
		["text", "2", "combat.taunt_growl"],
		["text", "3", "combat.agitate_growl"],
	]);
});
