// A season ends on its own at its end time in design/event_flags.js, on a running server: its drops stop, and its
// monsters, exchanges, NPCs, spawns and maps go back to normal, along with its own encounters. Pages that are already
// open keep the season's map until they reload. The season's maps only add walls to the ordinary ones, so the server
// refuses nothing such a page does.

var season_geometry = {}; // name: { loading, retry, maps } while a season's ordinary maps load

function season_end_logic(now) {
	if (!season_controls) return;
	now = now || Date.now();
	for (var name in event_ends) {
		if (!events[name] || now < Date.parse(event_ends[name])) continue;
		var geometry = season_ordinary_geometry(name, now);
		if (geometry) season_end(name, geometry);
	}
}

// The ordinary geometry of the maps a season replaced (the Christmas town and bank), loaded before anything changes so
// the whole season ends in one step. Null while it loads; a missing map document keeps the season's map for that map.
function season_ordinary_geometry(name, now) {
	var rule = (season_controls.rules || {})[name] || {},
		saved = ((season_controls.restore || {})[name] || {}).maps || {};
	var maps = Object.keys(rule.maps || {}).filter(function (map) {
		return G.maps[map] && saved[map] && saved[map].key;
	});
	if (!maps.length) return {};
	var state = season_geometry[name] || (season_geometry[name] = {});
	if (state.maps) return state.maps;
	if (state.loading || (state.retry && now < state.retry)) return null;
	state.loading = true;
	Promise.all(
		maps.map(function (map) {
			return get("MP_" + saved[map].key);
		}),
	)
		.then(function (records) {
			var loaded = {};
			maps.forEach(function (map, i) {
				if (records[i] && records[i].info && records[i].info.data) loaded[map] = records[i].info.data;
				else
					server_log("Season " + name + ": " + saved[map].key + " is missing, so " + map + " keeps its season map", 1);
			});
			state.maps = loaded;
		})
		.catch(function (e) {
			state.retry = Date.now() + 30000;
			log_trace("#X season " + name + " maps", e);
		})
		.finally(function () {
			state.loading = false;
		});
	return null;
}

function season_end(name, geometry) {
	var rule = (season_controls.rules || {})[name] || {};
	var leaving = []; // the season's NPCs as [map, id]
	for (var map in rule.npcs || {})
		rule.npcs[map].forEach(function (npc) {
			leaving.push([map, npc.id]);
		});
	season_controls.end(
		{ event_flags: G.event_flags, maps: G.maps, items: G.items, drops: D.drops, monsters: G.monsters },
		name,
		season_controls.restore,
	);
	events[name] = false;
	delete season_geometry[name];
	// Its NPCs leave the running maps, then each changed map is set up again from the ordinary definitions and geometry:
	// shops, references, the exchange and quest NPCs (Candy Canes, Mistletoe and Ornaments go back to Xyn)
	leaving.forEach(function (entry) {
		var map = G.maps[entry[0]],
			quest = G.npcs[entry[1]] && G.npcs[entry[1]].quest;
		if (!map) return;
		if (map.ref) delete map.ref[entry[1]];
		if (quest && G.quests && G.quests[quest] && G.quests[quest].id === entry[1]) delete G.quests[quest];
		for (var id in instances) if (instances[id].map === entry[0]) remove_live_npc(instances[id], entry[1]);
	});
	for (var map in geometry) G.geometry[map] = geometry[map];
	Object.keys(Object.assign({}, rule.maps, rule.npcs, rule.spawns)).forEach(function (map) {
		if (G.maps[map]) process_game_map(map);
	});
	// The ordinary maps' movement grids come precomputed with the release (node/precompute_bfs.js)
	for (var map in geometry) {
		delete smap_data[map];
		delete amap_data[map];
		server_bfs(map);
		for (var worker of workers)
			worker.postMessage({
				type: "map_data",
				map: map,
				geometry: G.geometry[map],
				smap_data: smap_data[map],
				amap_data: amap_data[map],
			});
	}
	season_remove_spawns(name);
	if (name == "halloween") halloween_season_end();
	if (name == "holidayseason") holiday_season_end();
	server_log("Season " + name + " ended", 1);
	broadcast(
		"server_message",
		localization.message("server.server_message.season_ended." + name, {}, { color: "#E6AE3F" }),
	);
	// open pages replace their status with this one, so the season leaves their Events window now
	delete E[name];
	broadcast_e();
}

// The season's own spawns (the frozen Reindeer) leave with it, and so do their queued respawns
function season_remove_spawns(name) {
	var sweep = function () {
		for (var id in instances)
			for (var mid in instances[id].monsters) {
				var monster = instances[id].monsters[mid];
				if (!monster.map_def || monster.map_def.season !== name) continue;
				remove_monster(monster, { method: "disappear" });
				delete E[monster.type];
			}
		for (var i = monster_respawns.length - 1; i >= 0; i--) {
			var map_def = monster_respawns[i][0].map_def;
			if (map_def && map_def.season === name) monster_respawns.splice(i, 1);
		}
	};
	sweep();
	setTimeout(sweep, 1000); // a stuck monster is recreated half a second after its removal
}

// The Grinch only comes for the Holiday Season; the Snowman keeps its rare visits all year
function holiday_season_end() {
	for (var id in instances)
		for (var mid in instances[id].monsters) {
			var monster = instances[id].monsters[mid];
			if (monster.type == "grinch") remove_monster(monster, { method: "disappear" });
		}
	delete E.grinch;
	delete timers.grinch;
}
