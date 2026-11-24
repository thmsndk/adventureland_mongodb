"use strict";

// The frozen Reindeer at Santa's camp (Holiday Season). It appears frozen with a nearly empty health
// bar; every player hit on it heals instead of hurting, the cold keeps draining it, and a full health
// bar sends it back to Santa's sleigh with the cooperative rewards of a kill. Healing earns the points.
// Tuning lives in the monster's `rescue` block in design/monsters.js.
module.exports = function ({
	get_game,
	get_npc,
	broadcast,
	broadcast_e,
	xy_emit,
	disappearing_text,
	localization,
	issue_monster_award,
	remove_monster,
	respawn_at,
	get_server,
	get_E,
	now,
}) {
	const config = (monster) => {
		const def = monster && get_game().monsters[monster.type];
		return (def && def.rescue) || null;
	};
	const active = (monster) => !!(monster && monster.is_monster && !monster.dead && config(monster));
	const publish = (monster) => {
		monster.u = true;
		monster.cid++;
	};
	const santa_says = (id, data) => {
		const santa = get_npc("santa");
		if (santa)
			xy_emit(
				santa,
				"chat_log",
				localization.message(id, data || {}, { owner: santa.name, id: "santa", color: "#DF2A2F" }),
			);
	};
	function status(monster) {
		if (!active(monster)) return;
		get_E()[monster.type] = {
			live: true,
			map: monster.map,
			x: monster.x,
			y: monster.y,
			hp: monster.hp,
			max_hp: monster.max_hp,
		};
	}

	// A fresh Reindeer starts frozen. A saved state (server restart, relocation) keeps its health.
	function spawned(monster, args) {
		const c = config(monster);
		if (!c) return;
		monster.rescue = { quarter: 0, last: +now() };
		if (args && args.last_state) {
			monster.rescue.quarter = Math.floor((monster.hp / monster.max_hp) * 4);
			return status(monster);
		}
		monster.hp = Math.max(1, Math.round(monster.max_hp * c.start));
		status(monster);
		if (!get_server().live) return;
		broadcast("server_message", localization.message("server.reindeer.hurt", {}, { color: c.color, event: true }));
		santa_says("server.reindeer.santa_hurt");
		xy_emit(monster, "ui", { type: "reindeer", stage: "hurt", id: monster.id, x: monster.x, y: monster.y });
		broadcast_e();
	}

	// commence_attack: a player's attack on it becomes a heal, from any class
	const heals = (attacker, target) => !!(attacker && attacker.is_player && active(target));

	// complete_attack: nothing may hurt it (splash from fights nearby, monsters, conditions)
	const shielded = (target, info) => active(target) && !info.heal;

	// complete_attack: the healed amount is the helper's contribution
	const points = (target, net, mnet) => (active(target) && net < 0 ? -net : mnet);

	// complete_attack: after a heal landed
	function healed(monster) {
		if (!active(monster)) return;
		const quarter = Math.min(4, Math.floor((monster.hp / monster.max_hp) * 4));
		if (monster.hp >= monster.max_hp) return complete(monster);
		if (quarter > monster.rescue.quarter) {
			monster.rescue.quarter = quarter;
			disappearing_text({}, monster, localization.message("server.reindeer.warmer", {}), {
				xy: 1,
				size: "huge",
				color: "#F5B94C",
				nv: 1,
			});
			xy_emit(monster, "ui", { type: "reindeer", stage: "warmer", id: monster.id, quarter });
			santa_says(
				["", "server.reindeer.santa_quarter", "server.reindeer.santa_half", "server.reindeer.santa_most"][quarter],
			);
		}
		status(monster);
	}

	function complete(monster) {
		const def = get_game().monsters[monster.type];
		monster.hp = monster.max_hp;
		xy_emit(monster, "ui", { type: "reindeer", stage: "healed", id: monster.id, x: monster.x, y: monster.y });
		santa_says("server.reindeer.santa_thanks");
		broadcast(
			"server_message",
			localization.message("server.reindeer.healed", {}, { color: def.rescue.color, event: true }),
		);
		issue_monster_award(monster);
		remove_monster(monster, { method: "disappear", reason: "rescued" });
		// the event button shows when it returns; with no respawn coming (a one-off spawn) the button goes away
		const spawn = respawn_at(monster);
		if (spawn) get_E()[monster.type] = { live: false, spawn: new Date(spawn) };
		else delete get_E()[monster.type];
		broadcast_e();
	}

	// The cold keeps draining it (rescue.drain of its health a second), never below the floor; it cannot die of it
	function tick(monster) {
		if (!active(monster) || !monster.rescue) return;
		const c = config(monster),
			t = +now(),
			seconds = Math.min(5, (t - monster.rescue.last) / 1000);
		monster.rescue.last = t;
		const floor = Math.round(monster.max_hp * c.floor);
		if (monster.hp <= floor || seconds <= 0) return;
		const hp = Math.max(floor, Math.round(monster.hp - monster.max_hp * c.drain * seconds));
		if (hp == monster.hp) return;
		monster.hp = hp;
		monster.rescue.quarter = Math.min(monster.rescue.quarter, Math.floor((hp / monster.max_hp) * 4));
		publish(monster);
		status(monster);
	}

	return { active, spawned, heals, shielded, points, healed, tick };
};
