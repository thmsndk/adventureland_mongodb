// Reindeer Rescue (Holiday Season): the frozen Reindeer at Santa's camp. A frost filter turns it icy blue
// and thaws with its health, it shivers while it is cold, every heal sends up golden sparks, each quarter
// cracks the ice with a ring of sparkles, and a full heal shatters the ice and sends it leaping into the sky
// over confetti and fireworks. The server side is node/logic/reindeer_rescue.js.

// Color matrix for the frozen coat: pale icy blue and brighter, with the dark outline kept readable
var reindeer_frost_matrix = [0.3, 0.4, 0.1, 0, 0.12, 0.3, 0.5, 0.12, 0, 0.22, 0.3, 0.5, 0.25, 0, 0.4, 0, 0, 0, 1, 0];
var reindeer_identity_matrix = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];

function reindeer_rescue_monster(entity) {
	return !!(entity && entity.type == "monster" && G.monsters[entity.mtype] && G.monsters[entity.mtype].rescue);
}

// How far it has thawed: 0 frozen solid (it arrives at a few percent), 1 its own warm coat
function reindeer_warmth(entity) {
	var w = entity.max_hp ? Math.max(0, Math.min(1, (entity.hp / entity.max_hp - 0.05) / 0.95)) : 1;
	return w * w * (3 - 2 * w);
}

// Every frame, from draw_entities: the frost follows its health, flakes drift off and it shivers when cold
function reindeer_thaw(entity) {
	if (no_graphics || !reindeer_rescue_monster(entity) || entity.dead) return;
	var warmth = reindeer_warmth(entity);
	if (!entity.cfilter_reindeer) {
		entity.cfilter_reindeer = new PIXI.filters.ColorMatrixFilter();
		regather_filters(entity);
	}
	if (entity.reindeer_warmth !== warmth) {
		entity.reindeer_warmth = warmth;
		var matrix = [];
		for (var i = 0; i < 20; i++) matrix.push(reindeer_frost_matrix[i] + (reindeer_identity_matrix[i] - reindeer_frost_matrix[i]) * warmth);
		entity.cfilter_reindeer.matrix = matrix;
	}
	if (warmth < 0.85 && Math.random() < 0.04 * (1 - warmth)) assassin_smoke(entity.real_x + (Math.random() * 44 - 22), entity.real_y - 10 - Math.random() * 50, "snowflake");
	if (warmth < 0.5 && !entity.shaking && Math.random() < 0.006) reindeer_shiver(entity);
}

// A short cold shiver: a few one-pixel jolts that end where they started
function reindeer_shiver(entity) {
	if (no_graphics) return;
	entity.shaking = true;
	[1, -2, 2, -2, 1].forEach(function (dx, i) {
		draw_timeout(function () {
			entity.real_x += dx;
			if (i == 4) delete entity.shaking;
		}, 45 * (i + 1));
	});
}

// A heal landed on it (the "hit" handler): golden sparks where the warmth hit
function reindeer_heal_fx(entity) {
	if (no_graphics || !reindeer_rescue_monster(entity)) return;
	assassin_smoke(entity.real_x + (Math.random() * 36 - 18), entity.real_y - 16 - Math.random() * 34, "crackle");
	if (Math.random() < 0.35) assassin_smoke(entity.real_x + (Math.random() * 30 - 15), entity.real_y - 24 - Math.random() * 24, "crackle");
}

// A ring of sparkles around a spot, popping one after another
function reindeer_ring(x, y, radius, count, type) {
	if (no_graphics) return;
	for (var i = 0; i < count; i++)
		(function (a, delay) {
			draw_timeout(function () {
				assassin_smoke(x + Math.cos(a) * radius, y + Math.sin(a) * radius * 0.6, type);
			}, delay);
		})((Math.PI * 2 * i) / count, i * 35);
}

// Chunks of ice cracking off its body, each at the ice crack's own size
function reindeer_cracks(x, y, count) {
	if (no_graphics) return;
	for (var i = 0; i < count; i++)
		draw_timeout(function () {
			assassin_smoke(x + (Math.random() * 32 - 16), y - 12 - Math.random() * 40, "icecrack");
		}, i * 70);
}

// Server "ui" events of type "reindeer": hurt (it arrives frozen), warmer (another quarter), healed (full health)
function reindeer_effect(data) {
	if (no_graphics || no_html) return;
	var entity = get_entity(data.id),
		x = entity ? entity.real_x : data.x,
		y = entity ? entity.real_y : data.y;
	if (x === undefined || y === undefined) return;
	if (data.stage == "hurt") {
		// it usually arrives a moment after this event, inside the flurry
		sfx("whoosh", x, y);
		reindeer_ring(x, y - 24, 38, 12, "snowflake");
		for (var i = 0; i < 10; i++)
			draw_timeout(function () {
				assassin_smoke(x + (Math.random() * 64 - 32), y - Math.random() * 56, "snowflake");
			}, 300 + i * 110);
	} else if (data.stage == "warmer") {
		sfx("reflect", x, y);
		reindeer_cracks(x, y, 3);
		reindeer_ring(x, y - 26, 34, 10, "crackle");
		firecrackers({ real_x: x, real_y: y - 20 });
	} else if (data.stage == "healed") {
		sfx("level_up", x, y);
		reindeer_cracks(x, y, 6);
		reindeer_ring(x, y - 20, 30, 12, "snowball_hit");
		// the celebration stays over the camp while the Reindeer flies off
		confetti_shower({ real_x: x, real_y: y - 10 }, 2);
		firecrackers({ real_x: x, real_y: y - 10 });
		draw_timeout(function () {
			firecrackers({ real_x: x - 40, real_y: y - 30 });
			firecrackers({ real_x: x + 40, real_y: y - 30 });
		}, 700);
	}
}

// The healed Reindeer hops twice, then leaps up and away in an arc with a trail of sparkles
// (draw_entities runs this instead of the fade for a removal with reason "rescued")
function reindeer_takeoff(entity, step) {
	return function () {
		if (no_graphics) return;
		if (is_hidden() || step > 110) return destroy_sprite(entity, "children");
		if (entity.cfilter_reindeer) {
			delete entity.cfilter_reindeer;
			regather_filters(entity);
		}
		// rise without changing its draw order, so it flies over the camp instead of behind it
		function lift(dy) {
			entity.real_y += dy;
			entity.y_disp = (entity.y_disp || 0) + dy;
		}
		if (step <= 24) {
			lift([0, -2, -2, -1, 1, 2, 2, 0, 0, 0, 0, 0][step % 12]);
			if (step == 13) sfx("whoosh", entity.real_x, entity.real_y);
		} else {
			var t = step - 24;
			lift(-(0.8 + t * 0.06));
			entity.real_x += 0.6 + t * 0.02;
			if (t % 2 == 0) assassin_smoke(entity.real_x + (Math.random() * 14 - 7), entity.real_y + 4, t % 6 ? "crackle" : "snowflake");
			if (step > 85) entity.real_alpha = Math.max(0, (110 - step) / 25);
		}
		entity.x = round(entity.real_x);
		entity.y = round(entity.real_y);
		update_sprite(entity);
		draw_timeout(reindeer_takeoff(entity, step + 1), 30, 1);
	};
}
