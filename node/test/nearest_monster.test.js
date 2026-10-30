"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const G = require("./helpers/design");
const { load } = require("./helpers/server_vm");

test("nearest-monster selection follows the server's Cave attack rules", () => {
	const player = { name: "Hero", x: 0, y: 0, map: "main", in: "cave" };
	const c = vm.createContext({
		G,
		character: player,
		parent: { entities: {}, distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y) },
		can_move_to: () => true,
	});
	load(c, "node/server.js", ["monster_to_client"]);
	load(c, "node/logic/cave_of_many_dreams.js", ["cave_hostile"]);
	load(c, "js/runner_functions.js", ["get_nearest_monster"]);
	const ordinary = { id: "goo", type: "monster", mtype: "goo", x: 20, y: 0, visible: true };
	for (const side of ["neutral", "ally", "victim", "enemy", "predator", "duel_left", "duel_right"]) {
		const actor = {
			id: "actor",
			type: "cave_npc",
			x: 1,
			y: 0,
			hp: 100,
			max_hp: 100,
			in: "cave",
			zone_actor: { room: "1:traveler", side, citizen: side === "neutral" },
		};
		const packet = c.monster_to_client(actor);
		c.parent.entities = { actor: { ...packet, type: "monster", mtype: packet.type, visible: true }, goo: ordinary };
		assert.equal(c.get_nearest_monster().id, c.cave_hostile(player, actor) ? "actor" : "goo", side);
	}
	c.parent.entities = { actor: { id: "actor", type: "monster", visible: true, x: 1, y: 0, cave: { side: "neutral" } } };
	assert.equal(c.get_nearest_monster(), null);
});
