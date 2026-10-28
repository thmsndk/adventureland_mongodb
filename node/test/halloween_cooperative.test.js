"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const G = require("./helpers/design");
const { load } = require("./helpers/server_vm");

function fixture(type) {
	const drops = [],
		credits = [];
	const players = Object.fromEntries(
		["Tank", "Helper", "Bystander"].map((name) => [
			name,
			{
				id: name,
				name,
				owner: name,
				type: "warrior",
				x: 0,
				y: 0,
				map: "halloween",
				in: "halloween",
				s: {},
				xpm: 1,
				xp: 0,
				p: { stats: { monsters: {}, monsters_diff: {} } },
				socket: {
					emit(event) {
						if (event === "kill_credit") credits.push(name);
					},
				},
			},
		]),
	);
	const c = vm.createContext({
		...G,
		G,
		players,
		name_to_id: { Tank: "Tank", Helper: "Helper", Bystander: "Bystander" },
		instances: { halloween: { map: "halloween", monsters: {} } },
		total_monsters: 0,
		monster_c: {},
		mode: {},
		server: { live: false },
		B: {},
		stats: { kills: {} },
		gameplay: "normal",
		parties: {},
		calculate_monster_stats() {},
		calculate_player_stats() {},
		target_player(m, p) {
			m.target = p.name;
		},
		get_player: (name) => players[name],
		encouragement_points() {},
		has_home_server_bonus: () => false,
		graveyard_fallen() {},
		monster_hunt_logic() {},
		witch_cipher_kill() {},
		encouragement_xp: (p, m, xp) => xp,
		resend() {},
		drop_something(p, m, share) {
			drops.push({ name: p.name, share });
		},
	});
	load(c, "node/server.js", [
		"new_monster",
		"add_coop_points",
		"calculate_monster_score",
		"issue_monster_award",
		"issue_monster_awards",
	]);
	const monster = c.new_monster("halloween", { type, stype: "spawn", x: 0, y: 0, target: "Tank" });
	return { c, players, monster, drops, credits };
}

test("spawned Jack-o Walkers credit contributors outside the target's party", () => {
	const { c, players, monster, drops, credits } = fixture("jackowalker");
	c.add_coop_points(monster, players.Tank, 40000);
	c.add_coop_points(monster, players.Helper, 20000);
	c.issue_monster_award(monster);
	assert.deepEqual(credits.sort(), ["Helper", "Tank"]);
	for (const name of credits) {
		assert.equal(players[name].p.stats.monsters.jackowalker, 1);
		assert.equal(players[name].p.stats.monsters_diff.jackowalker, 0);
		assert.equal(players[name].monster_stats_dirty, true);
		assert.ok(players[name].xp > 0 && players[name].xp < monster.xp);
	}
	assert.equal(players.Bystander.p.stats.monsters.jackowalker, undefined);
	assert.equal(drops.length, 2);
	assert.ok(drops.reduce((sum, drop) => sum + drop.share, 0) < 1);
	assert.equal(c.B.drop_table_multiplier, 1);
});

test("non-contributors and negligible contribution stay below normal cooperative credit limits", () => {
	const { c, players, monster, credits } = fixture("jackowalker");
	c.add_coop_points(monster, players.Tank, 60000);
	c.add_coop_points(monster, players.Helper, 0.01);
	monster.points.Offline = 10000;
	c.issue_monster_award(monster);
	assert.deepEqual(credits, ["Tank"]);
	assert.equal(players.Helper.p.stats.monsters.jackowalker, undefined);
});

test("ordinary monsters still award the target rather than unrelated attackers", () => {
	const { c, players, monster, credits } = fixture("goo");
	c.add_coop_points(monster, players.Helper, 100);
	c.issue_monster_award(monster);
	assert.deepEqual(credits, ["Tank"]);
	assert.equal(players.Helper.p.stats.monsters.goo, undefined);
});
