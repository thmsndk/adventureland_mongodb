"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const G = require("./helpers/design");
const { load, read } = require("./helpers/server_vm");

test("a monster keeps its living target when splash kills a bystander", () => {
	const stopped = [];
	const c = vm.createContext({
		G,
		min: Math.min,
		max: Math.max,
		floor: Math.floor,
		gameplay: "normal",
		is_pvp: false,
		is_in_pvp: () => false,
		generated_entry: () => false,
		stop_pursuit: (monster) => stopped.push(monster.target),
		rip: (player) => {
			player.rip = true;
		},
	});
	load(c, "node/server.js", ["defeated_by_a_monster"]);
	const monster = { type: "mrpumpkin", target: "Tank", max_hp: 100000 };
	for (const name of ["Bystander", "Tank"]) {
		const player = { name, type: "merchant", xp: 0, max_xp: 1000, isize: 0, socket: { emit() {} } };
		c.defeated_by_a_monster(monster, player);
		assert.equal(player.rip, true);
		assert.equal(stopped.length, name === "Tank" ? 1 : 0);
	}
});

test("player attack cooldown follows the final frequency and restores after conditions expire", () => {
	const packets = [];
	const c = vm.createContext({
		...G,
		G,
		goldm: 1,
		luckm: 1,
		xpm: 1,
		mode: {},
		parties: {},
		perfc: { cps: 0 },
		recalculate_vxy() {},
		mssince: () => 100,
	});
	const source = read("node/server.js");
	vm.runInContext(source.slice(source.indexOf("var stat_to_attr ="), source.indexOf("function apply_stats")), c);
	load(c, "node/server.js", ["apply_stats", "calculate_common_stats", "calculate_player_stats"]);
	const player = {
		type: "warrior",
		level: 50,
		xp: 0,
		gold: 0,
		hp: 1,
		mp: 1,
		items: [],
		citems: [],
		slots: {},
		s: {},
		p: {},
		map: "main",
		targets_p: 0,
		targets_m: 0,
		targets_u: 0,
		damage_type: "physical",
		last: { attack: new Date() },
		socket: { emit: (event, data) => packets.push({ event, data }) },
	};
	c.calculate_player_stats(player);
	const base = player.attack_ms;
	for (const state of [{ poisoned: {} }, { frozen: {} }, { poisoned: {}, frozen: {} }, {}]) {
		player.s = state;
		c.calculate_player_stats(player);
		assert.equal(player.attack_ms, Math.round(1000 / player.frequency));
		assert.equal(player.last_attack_ms, player.attack_ms);
		assert.equal(packets.at(-1).data.ms, player.attack_ms - 100);
	}
	assert.equal(player.attack_ms, base);
	player.tskin = "konami";
	c.calculate_player_stats(player);
	assert.equal(player.attack_ms, Math.round(1000 / player.frequency));
	assert.ok(player.attack_ms < base);
});

function freezeFixture(resistance = 50) {
	let now = Date.now(),
		random = 0.99;
	class Clock extends Date {
		constructor(...args) {
			super(...(args.length ? args : [now]));
		}
		static now() {
			return now;
		}
	}
	const packets = [];
	const c = vm.createContext({
		...G,
		G,
		Date: Clock,
		Math: Object.assign(Object.create(Math), { random: () => random }),
		goldm: 1,
		luckm: 1,
		xpm: 1,
		mode: {},
		parties: {},
		perfc: { cps: 0 },
		mssince: (date) => now - +date,
		recalculate_vxy() {},
		disappearing_text() {},
		server_log() {},
		rage_logic() {},
		send_xy_updates() {},
		pmap_get: () => ({}),
		market_patron_observe() {},
		add_call_cost() {},
		call_modifier: 1,
		xy_emit: (...args) => packets.push({ event: "resist", args }),
		player_to_client: (player) => ({ s: player.s, frequency: player.frequency, speed: player.speed }),
	});
	const source = read("node/server.js");
	vm.runInContext(source.slice(source.indexOf("var stat_to_attr ="), source.indexOf("function apply_stats")), c);
	load(c, "node/server_functions.js", ["set_frozen_strength", "decay_frozen", "add_condition"]);
	load(c, "node/server.js", [
		"apply_stats",
		"calculate_common_stats",
		"calculate_player_stats",
		"update_instance",
		"resend",
	]);
	const player = {
		name: "FreezeTest",
		id: "FreezeTest",
		is_player: true,
		type: "warrior",
		level: 50,
		xp: 0,
		gold: 0,
		hp: 10000,
		mp: 1,
		items: [{ name: "tracker" }],
		citems: [],
		slots: {},
		s: {},
		p: {},
		q: {},
		c: {},
		map: "main",
		in: "main",
		targets_p: 0,
		targets_m: 0,
		targets_u: 0,
		damage_type: "physical",
		last: { attack: new Clock(now - 100) },
		hitchhikers: [],
		cid: 1,
		red_zone: 0,
		monster_stats_cache: { fzresistance: resistance },
		socket: { emit: (event, data) => packets.push({ event, data }) },
	};
	c.current_socket = player.socket;
	c.calculate_player_stats(player);
	const baseline = { speed: player.speed, frequency: player.frequency, attack_ms: player.attack_ms };
	const instance = {
		map: "main",
		name: "main",
		last_update: new Clock(),
		players: { FreezeTest: player },
		monsters: {},
		observers: {},
	};
	return {
		c,
		player,
		baseline,
		packets,
		monster: { name: "Ice Golem", is_monster: true },
		otherPlayer: { name: "Opponent", is_player: true },
		roll(value) {
			random = value;
		},
		apply(from, duration) {
			const result = c.add_condition(player, "frozen", {
				monster: !!(from && from.is_monster && !from.owner),
				duration,
			});
			c.calculate_player_stats(player);
			return result;
		},
		tick(ms) {
			now += ms;
			c.update_instance(instance);
		},
	};
}

test("monster Frozen scales both penalties with resistance while player Frozen stays full strength", () => {
	for (const resistance of [-50, 0, 25, 50, 75]) {
		const h = freezeFixture(resistance);
		const strength = 1 - Math.max(0, resistance) / 100;
		h.apply(h.monster);
		assert.equal(h.player.s.frozen.ms, 5000);
		assert.equal(h.player.s.frozen.speed, -40 * strength);
		assert.equal(h.player.speed, Math.max(5, h.baseline.speed - 40 * strength));
		assert.ok(Math.abs(h.player.frequency / h.baseline.frequency - (1 - 0.7 * strength)) < 1e-12);
		h.apply(h.otherPlayer);
		assert.equal(h.player.s.frozen.frequencym, 0.3);
		assert.equal(h.player.s.frozen.speed, -40);
		assert.equal(h.player.frequency, h.baseline.frequency * 0.3);
	}
});

test("full resistance and failed resist rolls retain their existing boundaries", () => {
	const h = freezeFixture(50);
	h.roll(0.49);
	h.apply(h.monster);
	assert.equal(h.player.s.frozen, undefined);
	h.roll(0.5);
	h.apply(h.monster);
	assert.equal(h.player.s.frozen.frequencym, 0.65);
	const snapshot = JSON.stringify(h.player.s.frozen);
	h.roll(0.49);
	h.apply(h.otherPlayer);
	assert.equal(JSON.stringify(h.player.s.frozen), snapshot, "a resisted hit changes no existing freeze");
	for (const resistance of [100, 500]) {
		const immune = freezeFixture(resistance);
		immune.apply(immune.monster);
		assert.equal(immune.player.s.frozen, undefined);
	}
});

test("weaker monster reapplications cannot wash away or prolong a player freeze", () => {
	const h = freezeFixture(50);
	h.apply(h.otherPlayer);
	h.tick(3000);
	h.apply(h.monster);
	assert.equal(h.player.s.frozen.full_ms, 2000);
	assert.equal(h.player.s.frozen.ms, 5000);
	assert.equal(h.player.s.frozen.frequencym, 0.3);
	h.tick(2000);
	assert.equal(h.player.s.frozen.ms, 3000);
	assert.equal(h.player.s.frozen.frequencym, 0.65);
	assert.equal(h.player.speed, h.baseline.speed - 20);
	assert.equal(h.player.attack_ms, Math.round(1000 / (h.baseline.frequency * 0.65)));
	h.tick(3000);
	assert.equal(h.player.s.frozen, undefined);
	assert.equal(h.player.attack_ms, h.baseline.attack_ms);
	assert.equal(h.player.speed, h.baseline.speed);
});

test("Frozen samples resistance on each hit and preserves old and mixed-source lifetimes", () => {
	const h = freezeFixture(50);
	h.apply(h.monster);
	h.player.monster_stats_cache.fzresistance = 75;
	h.c.calculate_player_stats(h.player);
	assert.equal(h.player.s.frozen.frequencym, 0.65, "resistance changes do not rewrite a landed freeze");
	h.tick(1000);
	h.apply(h.monster);
	assert.equal(h.player.s.frozen.frequencym, 0.825);
	h.apply(h.otherPlayer, 1000);
	assert.equal(h.player.s.frozen.frequencym, 0.3);
	h.tick(1000);
	assert.equal(h.player.s.frozen.frequencym, 0.825);
	h.player.s.frozen = { ms: 2000 };
	h.apply(h.monster);
	assert.equal(h.player.s.frozen.full_ms, 2000, "an older unmarked freeze remains full strength");
	h.tick(2000);
	assert.equal(h.player.s.frozen.frequencym, 0.825);
});

test("actual frostball hits distinguish wild and player-owned monsters", () => {
	for (const owner of [undefined, "PlayerAccount"]) {
		const h = freezeFixture(50);
		Object.assign(h.player, { x: 0, y: 0, m: 0, a: {}, hits: 0 });
		const monster = {
			...h.monster,
			id: "ice",
			type: "icegolem",
			owner,
			x: 0,
			y: 0,
			map: "main",
			in: "main",
			m: 0,
			a: {},
			s: {},
			hp: 1000000,
			outgoing: 0,
			level: 1,
			points: {},
		};
		Object.assign(h.c, {
			B: { dps_tank_mult: 1 },
			instances: { main: { pmap: {}, players: { FreezeTest: h.player }, monsters: { ice: monster } } },
			is_in_pvp: () => false,
			is_invinc: () => false,
			encouragement_points() {},
			encouragement_wound() {},
			achievement_logic_monster_hit() {},
			add_pdps() {},
			add_coop_points() {},
		});
		load(h.c, "node/server.js", ["complete_attack", "redirect_guardians_oath_damage"]);
		const action = { pid: "frost", hid: monster.id, source: "frostball", projectile: "frostball", x: 0, y: 0, m: 0 };
		const before = h.player.hp;
		h.c.complete_attack(monster, h.player, {
			attack: 100,
			damage_type: "magical",
			atype: "frostball",
			conditions: ["frozen"],
			apiercing: 0,
			rpiercing: 0,
			attacker: monster,
			target: h.player,
			action,
			def: action,
		});
		assert.ok(h.player.hp < before, "the hit still deals damage");
		assert.equal(h.player.s.frozen.frequencym, owner ? 0.3 : 0.65);
		assert.equal(h.player.s.frozen.f, undefined, "source classification adds no unrelated attribution field");
	}
});

test("unmarked sources and player-owned monsters keep full Frozen; monsters are unchanged", () => {
	for (const source of [undefined, { is_monster: true, owner: "PlayerAccount", name: "Pet" }]) {
		const h = freezeFixture(75);
		h.c.add_condition(h.player, "frozen", source ? { from: source } : undefined);
		h.c.calculate_player_stats(h.player);
		assert.equal(h.player.s.frozen.speed, -40);
		assert.equal(h.player.s.frozen.frequencym, 0.3);
	}
	const h = freezeFixture();
	const monster = { is_monster: true, s: {}, cid: 1, speed: 40, frequency: 2, fzresistance: 75 };
	h.c.add_condition(monster, "frozen", { from: h.otherPlayer });
	assert.equal(monster.s.frozen.monster_strength, undefined);
	h.c.calculate_common_stats(monster);
	assert.equal(monster.frequency, 0.6);
	for (const resistance of [NaN, -Infinity]) {
		const invalid = freezeFixture(resistance);
		invalid.apply(invalid.monster);
		assert.equal(invalid.player.s.frozen.speed, -40);
		assert.equal(invalid.player.s.frozen.frequencym, 0.3);
	}
});
