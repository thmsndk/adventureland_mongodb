"use strict";

// A season can give a Shells purchase bonus ("extra_shells" in design/events.js): while it runs, purchases use its
// bonus instead of the base one in design/multipliers.js, it stops at the season's end time without a restart, and
// the Events window shows it under the season.
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { load, read, extract } = require("./helpers/server_vm");

const DURING = Date.parse("2026-12-20T12:00:00Z");

// The web server's globals for purchases: the real season switches, end times, event definitions and base bonus.
function web(holidayseason) {
	const c = vm.createContext({ console });
	vm.runInContext(read("design/event_flags.js"), c);
	vm.runInContext(read("design/events.js"), c);
	vm.runInContext(read("design/multipliers.js"), c);
	vm.runInContext("event_flags.holidayseason = " + holidayseason + "; event_flags.halloween = false;", c);
	load(c, "api.js", ["current_extra_shells", "purchased_shells_for_usd"]);
	return c;
}

test("purchases use the Holiday Season's 25% while it runs and the base 0% before and after", () => {
	const c = web(true);
	const end = Date.parse(vm.runInContext("event_ends.holidayseason", c));
	assert.equal(vm.runInContext("extra_shells", c), 0, "no bonus outside seasons");
	assert.equal(vm.runInContext("events.holidayseason.extra_shells", c), 25);
	assert.equal(c.current_extra_shells(DURING), 25);
	assert.equal(c.current_extra_shells(end - 1), 25);
	assert.equal(c.current_extra_shells(end), 0, "it stops at the season's end time, on a running server");
	assert.equal(web(false).current_extra_shells(DURING), 0, "before the season is switched on");
	// $10 is 800 Shells, $100 is 9,280 with the volume bonus; the season adds 25% on top
	assert.equal(c.purchased_shells_for_usd(10, c.current_extra_shells(DURING)), 1000);
	assert.equal(c.purchased_shells_for_usd(100, c.current_extra_shells(DURING)), 11600);
	assert.equal(c.purchased_shells_for_usd(10, c.current_extra_shells(end)), 800);
});

test("the real Steam payment start stores the season's bonus with the order", async () => {
	const orders = [];
	const c = web(true);
	Object.assign(c, {
		URL,
		Date: class extends Date {
			constructor(...args) {
				super(...(args.length ? args : [DURING]));
			}
			static now() {
				return DURING;
			}
		},
		STEAM_SHELL_USD_AMOUNTS: [1, 10, 25, 100, 500],
		STEAM_PURCHASE_COLLECTION: "steam_purchase",
		get_domain: async () => ({ tauri: true, language: "en" }),
		verify_tauri_steam_ticket: async () => "76561198000000000",
		get_ip: () => "127.0.0.1",
		insert_steam_purchase: async (_user, _steam_id, usd, shells, event_bonus) => {
			orders.push({ usd, shells, event_bonus });
			return {
				_id: "12345678901234567890",
				return_token: "a1".repeat(24),
				currency: "USD",
				item_id: 777150010,
				amount: 1000,
				shells,
				sandbox: false,
			};
		},
		steam_microtxn_request: async () => ({
			success: true,
			params: { steamurl: "https://checkout.steampowered.com/checkout/approvetxn?transid=77", transid: "77" },
		}),
		db: { collection: () => ({ updateOne: async () => {} }) },
	});
	// the purchase reads the season at its own moment: get_event_flags falls back to this context's Date.now()
	load(c, "api.js", ["steam_checkout_language", "steam_web_checkout_url", "steam_payment_start_api"]);
	const result = await c.steam_payment_start_api({
		user: { platform: "steam", pid: "76561198000000000" },
		usd: 10,
		ticket: "fixture-ticket",
		req: { get: () => "adventure.land" },
	});
	assert.equal(result.success, true);
	assert.deepEqual(orders, [{ usd: 10, shells: 1000, event_bonus: 25 }]);
	assert.equal(result.shells, 1000);
});

// The Events window's seasonal rows (js/event_schedule.js) with the game's own phrases.
function events_window(S) {
	const c = vm.createContext({ Intl });
	vm.runInContext(read("js/phrases.js"), c);
	c.phrase.load("en", require("../../languages/en/interface.js"));
	vm.runInContext(extract(read("common/js/common_functions.js"), "html_escape"), c);
	vm.runInContext(read("design/events.js"), c);
	c.G = { events: c.events, items: {} };
	c.S = S;
	c.item_container = (args) => "[item " + args.skin + "]";
	c.sprite = (name) => "[sprite " + name + "]";
	vm.runInContext(read("js/event_schedule.js"), c);
	c.schedule_now = () => DURING;
	return c.events_seasons_html();
}

test("the Events window shows the bonus under the running season, with the Shells info", () => {
	const html = events_window({
		holidayseason: true,
		event_ends: { holidayseason: Date.parse("2027-01-04T06:00:00Z") },
	});
	const season = html.indexOf("Holiday Season"),
		bonus = html.indexOf("25% extra Shells");
	assert.ok(season >= 0 && bonus > season, "the bonus row follows its season's row");
	const row = html.slice(html.lastIndexOf("<div class='agenda-row'>", bonus));
	assert.match(row, /\[item shells\]/);
	assert.match(row, /With every Shells purchase/);
	assert.match(row, /color:#7ACA8B/, "in the season's color");
	assert.match(row, /show_modal\(\$\("#shellsinfo"\)\.html\(\),\{url:"\/docs\/ref\/shells"\}\)/);
	// no bonus row for a season without one, or when the Holiday Season is not running
	assert.doesNotMatch(events_window({ halloween: true, event_ends: {} }), /extra Shells/);
	assert.doesNotMatch(events_window({ event_ends: {} }), /extra Shells/);
});
