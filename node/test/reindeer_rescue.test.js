"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const G = require("./helpers/design");
const { load } = require("./helpers/server_vm");
const localization = require("../../languages");

// The real new_monster, cooperative points, awards and removal from node/server.js around the Reindeer Rescue module
function fixture() {
	const log = { ui: [], chat: [], texts: [], broadcasts: [], removals: [], drops: [], credits: [] };
	let clock = 1000000;
	const player = (name) => ({
		id: name,
		name,
		owner: name,
		is_player: true,
		type: "priest",
		x: 1242,
		y: -1520,
		map: "winterland",
		in: "winterland",
		s: {},
		xpm: 1,
		xp: 0,
		p: { stats: { monsters: {}, monsters_diff: {} } },
		socket: {
			emit(event) {
				if (event === "kill_credit") log.credits.push(name);
			},
		},
	});
	const players = { Holly: player("Holly"), Ivy: player("Ivy") };
	const E = {};
	const c = vm.createContext({
		...G,
		G,
		players,
		name_to_id: { Holly: "Holly", Ivy: "Ivy" },
		instances: { winterland: { map: "winterland", monsters: {}, players: {} } },
		npcs: { santa: { name: "Santa", in: "winterland", map: "winterland", x: 1242, y: -1631 } },
		monster_respawns: [],
		total_monsters: 0,
		monster_c: {},
		mode: {},
		server: { live: true },
		B: {},
		stats: { kills: {} },
		gameplay: "normal",
		parties: {},
		E,
		calculate_monster_stats() {},
		calculate_player_stats() {},
		target_player() {},
		get_player: (name) => players[name],
		encouragement_points() {},
		has_home_server_bonus: () => false,
		graveyard_fallen() {},
		monster_hunt_logic() {},
		encouragement_xp: (p, m, xp) => xp,
		resend() {},
		reduce_targets() {},
		drop_something(p, m, share) {
			log.drops.push({ name: p.name, share });
		},
		remove_entity_emit(entity, event, data) {
			log.removals.push({ event, data });
		},
	});
	load(c, "node/server.js", [
		"new_monster",
		"add_coop_points",
		"calculate_monster_score",
		"issue_monster_award",
		"issue_monster_awards",
		"remove_monster",
	]);
	c.reindeer_rescue = require("../logic/reindeer_rescue")({
		get_game: () => c.G,
		get_npc: (id) => c.npcs[id],
		broadcast: (event, data) => log.broadcasts.push({ event, data }),
		broadcast_e() {},
		xy_emit(entity, event, data) {
			if (event === "ui") log.ui.push(data);
			if (event === "chat_log") log.chat.push(data);
		},
		disappearing_text: (socket, entity, text) => log.texts.push(text),
		localization,
		issue_monster_award: (monster) => c.issue_monster_award(monster),
		remove_monster: (monster, args) => c.remove_monster(monster, args),
		respawn_at: (monster) => {
			const r = c.monster_respawns.find((x) => x[0] === monster);
			return r ? r[2] + r[1] : null;
		},
		get_server: () => c.server,
		get_E: () => E,
		now: () => new Date(clock),
	});
	const map_def = { type: "rudolph", boundary: [1065, -1598, 1418, -1449], count: 1 };
	const monster = c.new_monster("winterland", map_def);
	return { c, monster, log, E, players, tick: (ms) => (clock += ms) };
}

test("the Reindeer appears frozen, with Santa calling for help", () => {
	const { monster, log, E } = fixture();
	const rescue = G.monsters.rudolph.rescue;
	assert.equal(monster.hp, Math.round(monster.max_hp * rescue.start));
	assert.equal(log.broadcasts[0].data.phrase, "server.reindeer.hurt");
	assert.equal(log.chat[0].phrase, "server.reindeer.santa_hurt");
	assert.equal(log.chat[0].owner, "Santa");
	assert.deepEqual(log.ui[0], { type: "reindeer", stage: "hurt", id: monster.id, x: monster.x, y: monster.y });
	assert.equal(E.rudolph.live, true);
	assert.equal(E.rudolph.hp, monster.hp);
});

test("only heals reach it, every player attack becomes one, and heals earn the points", () => {
	const { c, monster, players } = fixture();
	assert.equal(c.reindeer_rescue.heals(players.Holly, monster), true);
	assert.equal(c.reindeer_rescue.heals(monster, players.Holly), false);
	assert.equal(c.reindeer_rescue.shielded(monster, { heal: false }), true);
	assert.equal(c.reindeer_rescue.shielded(monster, { heal: true }), false);
	assert.equal(c.reindeer_rescue.points(monster, -5000, -5000), 5000);
	assert.equal(c.reindeer_rescue.points(players.Holly, -5000, 123), 123);
	c.add_coop_points(monster, players.Holly, c.reindeer_rescue.points(monster, -5000, -5000));
	assert.equal(monster.points.Holly, 5000);
});

test("the cold drains it down to the floor and no further", () => {
	const { c, monster, tick } = fixture();
	const rescue = G.monsters.rudolph.rescue;
	monster.hp = Math.round(monster.max_hp * 0.5);
	tick(2000);
	c.reindeer_rescue.tick(monster);
	assert.equal(monster.hp, Math.round(monster.max_hp * 0.5 - monster.max_hp * rescue.drain * 2));
	for (let i = 0; i < 400; i++) {
		tick(5000);
		c.reindeer_rescue.tick(monster);
	}
	assert.equal(monster.hp, Math.round(monster.max_hp * rescue.floor));
});

test("each quarter cheers once, and full health sends it off with cooperative rewards", () => {
	const { c, monster, log, E, players } = fixture();
	c.add_coop_points(monster, players.Holly, 3000000);
	c.add_coop_points(monster, players.Ivy, 1000000);
	monster.hp = Math.round(monster.max_hp * 0.3);
	c.reindeer_rescue.healed(monster);
	c.reindeer_rescue.healed(monster);
	assert.deepEqual(
		log.texts.map((t) => t.phrase),
		["server.reindeer.warmer"],
	);
	assert.deepEqual(
		log.chat.map((m) => m.phrase),
		["server.reindeer.santa_hurt", "server.reindeer.santa_quarter"],
	);
	monster.hp = monster.max_hp;
	c.reindeer_rescue.healed(monster);
	assert.equal(log.ui.at(-1).stage, "healed");
	assert.equal(log.chat.at(-1).phrase, "server.reindeer.santa_thanks");
	assert.equal(log.broadcasts.at(-1).data.phrase, "server.reindeer.healed");
	assert.deepEqual(log.drops.map((d) => d.name).sort(), ["Holly", "Ivy"]);
	assert.ok(log.drops.find((d) => d.name === "Holly").share > log.drops.find((d) => d.name === "Ivy").share);
	assert.deepEqual(log.credits.sort(), ["Holly", "Ivy"]);
	assert.equal(log.removals.length, 1);
	assert.equal(log.removals[0].event, "disappear");
	assert.equal(log.removals[0].data.reason, "rescued");
	assert.equal(monster.dead, true);
	assert.equal(c.monster_respawns.length, 1, "it comes back after its respawn time");
	assert.equal(E.rudolph.live, false);
	assert.ok(E.rudolph.spawn instanceof Date);
	assert.equal(c.reindeer_rescue.active(monster), false);
});

test("the Reindeer's rewards are holiday items and every phrase exists", () => {
	assert.deepEqual(JSON.parse(JSON.stringify(G.drops.monsters.rudolph.map((row) => row[1]))), [
		"candycane",
		"hotchocolate",
		"rednose",
		"iceskates",
		"jinglebell",
	]);
	for (const id of [
		"hurt",
		"healed",
		"santa_hurt",
		"santa_quarter",
		"santa_half",
		"santa_most",
		"santa_thanks",
		"warmer",
	]) {
		const message = localization.message("server.reindeer." + id, {});
		assert.ok(message.message && message.message !== "server.reindeer." + id, id);
	}
});
