const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { load } = require("./helpers/server_vm");

const settle = () => new Promise(setImmediate);

// server_id already carries the "SR_" prefix, like every saved server record's id
function fixture() {
	const looked_up = [],
		events = [],
		saved = [];
	const server = { _id: "SR_US3", region: "US", name: "III" };
	const hero = { name: "Hero", owner: "account", socket: { emit() {} } };
	const context = vm.createContext({
		server_id: "SR_US3",
		Dev: false,
		console: { log() {}, error() {} },
		parties: { Hero: ["Hero"] },
		players: { hero },
		name_to_id: { Hero: "hero" },
		in_arr: (value, array) => array.includes(value),
		get_player: (name) => (name === "Hero" ? hero : null),
		get: async (id) => {
			looked_up.push(id);
			return id === server._id ? server : null;
		},
		add_event: async (element, type, tags, args) => events.push({ element, type, message: args.info.message }),
		insert: async (message) => saved.push(message),
		random_string: () => "x",
	});
	load(context, "node/server_functions.js", ["party_emit", "server_log", "appengine_log"]);
	return { context, looked_up, events, saved };
}

test("violation and severe-error events are recorded against the realm's own server", async () => {
	const f = fixture();
	f.context.appengine_log("violation", "move_line: Hero afk: false code: true");
	f.context.server_log("#X SEVERE not_in_game stop_call", 1);
	await settle();
	assert.deepEqual(f.looked_up, ["SR_US3", "SR_US3"]);
	assert.deepEqual(
		f.events.map((event) => [event.type, event.message]),
		[
			["violation", "US III: move_line: Hero afk: false code: true"],
			["notice", "US III: #X SEVERE not_in_game stop_call"],
		],
	);
});

test("party chat history names the realm's server id", async () => {
	const f = fixture();
	f.context.party_emit("Hero", "partym", { owner: "Hero", message: "hi" });
	await settle();
	assert.equal(f.saved.length, 1);
	assert.equal(f.saved[0].server, "SR_US3");
	assert.equal(f.saved[0].info.message, "hi");
});
