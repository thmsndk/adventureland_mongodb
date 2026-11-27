"use strict";

// The Holiday Season ends on its own at its end time (design/event_flags.js), without a restart: the web server's game
// data and a running game server go back to the ordinary maps, NPCs, spawns, exchanges and drops. Runs the real web
// data builder (main.js), the real season end (node/logic/season_end.js), NPC removal, map setup, grid loader, monster
// removal and exchange handler.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const { read, extract, load, localize, socketHandler } = require("./helpers/server_vm");
const root = path.resolve(__dirname, "../..");
const plain = (value) => JSON.parse(JSON.stringify(value));
const main = read("main.js");
const END = Date.parse("2027-01-04T06:00:00.000Z");
const SEASON_NPCS = ["newyear_tree", "mistletoe", "santa", "ornaments"];

// The web server's design scope with the Holiday Season on (or off) and ending at END, on a clock the test moves
function web(holidayseason = true) {
	const clock = { now: END - 60000 };
	const c = vm.createContext({
		console: { log() {} },
		path,
		fs: {
			readFileSync(filename) {
				let source = fs.readFileSync(filename, "utf8");
				if (filename.endsWith("design/event_flags.js"))
					source +=
						"\nObject.assign(event_flags," +
						JSON.stringify({ holidayseason, halloween: false }) +
						");\nevent_ends = { holidayseason: " +
						JSON.stringify(new Date(END).toISOString()) +
						" };";
				return source;
			},
		},
		Date: class extends Date {
			constructor(...args) {
				super(...(args.length ? args : [clock.now]));
			}
			static now() {
				return clock.now;
			}
		},
		__dirname: root,
		Version: 1,
		docs: {},
		gameplay: "normal",
		get: (key) => ({ info: { data: { x_lines: [[0, -10, 10]], y_lines: [[0, -10, 10]], placements: [], key } } }),
	});
	vm.runInContext(read("common/js/common_functions.js"), c);
	vm.runInContext(main.slice(main.indexOf("// /design"), main.indexOf("// docs")), c);
	vm.runInContext(extract(main, "end_seasons"), c);
	vm.runInContext(extract(main, "get_browser_data"), c);
	return { c, clock };
}

test("the web server serves the ordinary game data once the Holiday Season ends", async () => {
	const { c, clock } = web();
	const during = await c.get_browser_data();
	assert.equal(during.maps.main.key, "jayson_ALMap2_v2_xmas");
	assert.equal(during.event_flags.holidayseason, true);
	assert.equal(during.items.candycane.quest, "candycane");
	assert.ok(during.maps.winterland.monsters.some((spawn) => spawn.type == "rudolph"));
	const ordinary = await web(false).c.get_browser_data();
	clock.now = END;
	const after = await c.get_browser_data();
	for (const map of ["main", "bank", "winterland", "winter_inn"]) {
		assert.equal(after.maps[map].key, ordinary.maps[map].key, map);
		assert.deepEqual(plain(after.maps[map].npcs), plain(ordinary.maps[map].npcs), map + " NPCs");
		assert.deepEqual(plain(after.maps[map].monsters), plain(ordinary.maps[map].monsters), map + " spawns");
	}
	for (const item of ["candycane", "mistletoe", "ornament"]) assert.equal(after.items[item].quest, undefined, item);
	assert.deepEqual(plain(after.drops.maps.global), plain(ordinary.drops.maps.global), "the season drops stop");
	assert.deepEqual(plain(after.event_flags), plain(ordinary.event_flags));
	assert.equal(after.geometry.main.key, "MP_jayson_ALMap2_v2", "pages load the ordinary town");
	assert.equal(after.geometry.bank.key, "MP_jayson_bank0");
});

test("a running game server ends the Holiday Season in one step and only once", async () => {
	const { c } = web();
	c.G = await c.get_browser_data();
	vm.runInContext(read("js/old_common_functions.js"), c);
	c.process_game_data();
	const emitted = [],
		posted = [],
		sent = [],
		later = [];
	Object.assign(c, {
		season_controls: { restore: c.season_data.event_restore, end: c.end_event_flag, rules: c.event_rules },
		events: { holidayseason: true },
		D: { drops: c.G.drops },
		B: { sell_dist: 400 },
		E: { holidayseason: true, rudolph: { live: true }, grinch: { live: true } },
		timers: { grinch: 1, snowman: 2 },
		npcs: {},
		instances: {},
		players: {},
		name_to_id: {},
		monster_c: { rudolph: 1, grinch: 1 },
		monster_respawns: [],
		workers: [{ postMessage: (message) => posted.push(message) }],
		smap_data: {},
		amap_data: {},
		Dev: false,
		options: {},
		false_socket: {},
		really_old: new Date(0),
		start_moving_element() {},
		instance_emit: (instance, event, data) => emitted.push([instance.name, event, data.id]),
		remove_entity_emit: (entity, event) => emitted.push([entity.in, event, entity.id]),
		reduce_targets() {},
		server_bfs2: (map) => assert.fail("rebuilt the grid of " + map + " instead of using the precomputed one"),
		broadcast: (name, packet) => sent.push([name, packet.phrase]),
		broadcast_e() {},
		server_log() {},
		log_trace: (where, e) => assert.fail(where + ": " + e),
		halloween_season_end: () => assert.fail("Halloween is not running"),
		setTimeout: (callback) => later.push(callback),
		a_score: {},
		resend() {},
	});
	localize(c);
	load(c, "node/server_functions.js", ["create_npc", "remove_live_npc", "server_bfs", "cache_item"]);
	vm.runInContext(read("node/server_functions.js").match(/var NPC_prefix = "[^"]*";/)[0], c);
	vm.runInContext(read("node/server_functions.js").match(/var item_p_ignore = \{[\s\S]*?\};/)[0], c);
	load(c, "node/server.js", ["remove_monster", "consume", "add_item", "create_new_item"]);
	vm.runInContext(read("node/logic/season_end.js"), c);
	// The release's grids: the Christmas town and bank, and the ordinary ones for after the season
	c.precomputed_bfs = {
		map_keys: { main: "jayson_ALMap2_v2_xmas", bank: "jayson_bank0.Xmas" },
		smap_data: {},
		amap_data: {},
		// composed scenery adds the same collision lines to both versions of a map
		collision: Object.fromEntries(["main", "bank"].map((map) => [map, c.G.maps[map].collision_key])),
		alternates: {
			main: { jayson_ALMap2_v2: { smap_data: { town: "ordinary" }, amap_data: { town: "ordinary" } } },
			bank: { jayson_bank0: { smap_data: { bank: "ordinary" }, amap_data: { bank: "ordinary" } } },
		},
	};
	// Live maps with every NPC, a watcher who has seen them, the frozen Reindeer, a queued Reindeer and Goo, the Grinch
	for (const map of ["main", "bank", "winterland", "winter_inn"]) {
		const instance = (c.instances[map] = {
			name: map,
			map,
			players: {},
			monsters: {},
			observers: {},
			pmap: {},
			npcs: 0,
		});
		for (const entry of c.G.maps[map].npcs) {
			const def = c.G.npcs[entry.id];
			if (!entry.position || instance.players[c.NPC_prefix + def.name]) continue;
			c.npcs[entry.id] = instance.players[c.NPC_prefix + def.name] = c.create_npc(def, entry, instance);
			instance.npcs++;
		}
		instance.players.watcher = {
			id: "Watcher",
			seen: Object.fromEntries(Object.values(instance.players).map((npc) => [npc.id, 1])),
		};
	}
	const reindeer_spawn = c.G.maps.winterland.monsters.find((spawn) => spawn.type == "rudolph");
	assert.equal(reindeer_spawn.season, "holidayseason");
	const monster = (id, type, map_def) => ({
		id,
		type,
		map_def,
		in: "winterland",
		oin: "winterland",
		map: "winterland",
		x: 1175,
		y: -1562,
	});
	c.instances.winterland.monsters = {
		r1: monster("r1", "rudolph", reindeer_spawn),
		g1: monster("g1", "grinch", { special: true }),
	};
	const goo = [{ type: "goo", map_def: c.G.maps.main.monsters[0], oin: "main" }, 5000, 0];
	c.monster_respawns.push([monster("r0", "rudolph", reindeer_spawn), 900000, 0], goo);
	const santa_spot = plain(c.G.quests.candycane);
	const others = Object.keys(c.npcs).filter((id) => !SEASON_NPCS.includes(id));

	c.season_end_logic(END - 1);
	assert.equal(c.events.holidayseason, true, "not before its end time");
	c.season_end_logic(END);
	assert.equal(c.events.holidayseason, true, "nothing changes while the ordinary maps load");
	await new Promise(setImmediate);
	c.season_end_logic(END);

	assert.equal(c.events.holidayseason, false);
	assert.equal(c.G.event_flags.holidayseason, false);
	assert.equal(c.E.holidayseason, undefined, "the status sent to open pages no longer lists the season");
	assert.deepEqual(sent, [["server_message", "server.server_message.season_ended.holidayseason"]]);
	// Maps: the ordinary town and bank with their precomputed grids, also sent to the pathfinding workers
	assert.equal(c.G.maps.main.key, "jayson_ALMap2_v2");
	assert.equal(c.G.maps.bank.key, "jayson_bank0");
	assert.equal(c.G.maps.main.data, c.G.geometry.main);
	assert.equal(c.G.geometry.main.key, "MP_jayson_ALMap2_v2");
	assert.equal(c.smap_data.main.town, "ordinary");
	assert.equal(c.amap_data.bank.bank, "ordinary");
	assert.deepEqual(
		posted.map((message) => [message.type, message.map, message.geometry.key, message.smap_data]),
		[
			["map_data", "main", "MP_jayson_ALMap2_v2", { town: "ordinary" }],
			["map_data", "bank", "MP_jayson_bank0", { bank: "ordinary" }],
		],
	);
	// NPCs: the season's four leave every live map and everyone is told; the others stay
	for (const id of SEASON_NPCS) {
		assert.equal(c.npcs[id], undefined, id);
		const name = "$" + c.G.npcs[id].name;
		assert.ok(
			emitted.some((entry) => entry[1] == "disappear" && entry[2] == name),
			id + " disappears",
		);
		for (const map in c.instances) {
			assert.equal(c.instances[map].players[c.NPC_prefix + c.G.npcs[id].name], undefined, id + " on " + map);
			assert.equal(c.instances[map].players.watcher.seen[name], undefined, id + " is forgotten");
			assert.equal((c.G.maps[map].ref || {})[id], undefined, id + " reference on " + map);
		}
	}
	for (const id of others) assert.ok(c.npcs[id], id + " stays");
	assert.equal(c.G.maps.main.exchange.id, "exchange", "Xyn is still the town's exchange");
	// Exchanges: Candy Canes, Mistletoe and Ornaments go back to Xyn; Santa's old spot no longer takes them
	for (const item of ["candycane", "mistletoe", "ornament"]) {
		assert.equal(c.G.items[item].quest, undefined, item);
		assert.equal(c.G.quests[item], undefined, item);
	}
	const exchange_at = (spot) => {
		const failures = [];
		const p = {
			id: "SeasonEnd",
			name: "SeasonEnd",
			...spot,
			q: {},
			s: {},
			p: { stats: { exchanges: {} } },
			items: [{ name: "candycane", q: 1 }],
			citems: [],
			esize: 41,
		};
		c.players = { SeasonEnd: p };
		c.socket = p.socket = { id: "SeasonEnd", emit() {} };
		c.fail_response = (reason) => failures.push(reason);
		c.success_response = () => {};
		socketHandler(c, "exchange")({ item_num: 0 });
		return failures;
	};
	assert.deepEqual(exchange_at(plain(c.G.maps.main.exchange)), [], "Xyn exchanges Candy Canes");
	assert.deepEqual(exchange_at(santa_spot), ["distance"], "Santa's old spot does not");
	// Spawns and encounters: the Reindeer and the Grinch leave, and the Reindeer's queued respawn with them
	assert.deepEqual(Object.keys(c.instances.winterland.monsters), []);
	assert.deepEqual(c.monster_respawns, [goo], "only the Goo is still queued");
	assert.ok(!c.G.maps.winterland.monsters.some((spawn) => spawn.season), "no season spawns are left");
	assert.equal(c.E.rudolph, undefined);
	assert.equal(c.E.grinch, undefined);
	assert.equal(c.timers.grinch, undefined);
	assert.equal(c.timers.snowman, 2, "the Snowman keeps its timer");
	assert.ok(!c.D.drops.maps.global.some((row) => ["ornament", "mistletoe", "candycane", "orbofsc"].includes(row[1])));
	// The second sweep finds nothing, and the season does not end twice
	later.forEach((callback) => callback());
	assert.deepEqual(c.monster_respawns, [goo]);
	c.season_end_logic(END + 1000);
	await new Promise(setImmediate);
	c.season_end_logic(END + 2000);
	assert.equal(sent.length, 1);
});

test("every season with an end time has its end message in the phrase catalog", () => {
	const catalog = require("../../languages").catalog("en");
	const c = vm.createContext({});
	vm.runInContext(read("design/event_flags.js"), c);
	for (const name in c.event_ends)
		assert.ok(catalog["server.server_message.season_ended." + name], "server.server_message.season_ended." + name);
});
