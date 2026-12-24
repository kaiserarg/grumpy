import { product } from "../shared/product";

export { product };

/** Every word on the public pages. Keep it true: no invented customers, quotes or numbers. */
export const preview = {
	short: "Early preview: do not use on production until an outside security review.",
	rest: "No such review has been done yet. Try it on a server you can afford to lose.",
};

export const landing = {
	headline: "Let coding agents work on your servers. See each change first.",
	promise: `${product.name} stands between an agent such as Claude Code, Codex or Cursor and your server. The agent can look around. When it wants to change something, you see exactly what, and approve it on your phone.`,
	example: {
		title: "You approve the change, not a description of it",
		text: "Your server works out what would be different, line by line or row by row. If anything has changed by the time you approve, it doesn't run.",
	},
	steps: {
		title: "How a change goes through",
		items: [
			{
				title: "The agent asks",
				text: "It picks from a fixed list of operations. There is no way to run a command of its own.",
			},
			{
				title: "Your server decides",
				text: "A small program there checks rules in a file that only you can edit on the server. Our service can be stricter than that file, never looser.",
			},
			{
				title: "You approve or deny",
				text: "Unless your rules say otherwise, every change waits. Approving takes a key that stays in your phone's browser, and that you accepted on the server.",
			},
			{
				title: "It saves, then changes",
				text: "Where a change can be undone, what was there is saved on your server first. An undo shows you what it will do, just like the change did.",
			},
		],
	},
	operations: {
		title: "What an agent can ask for",
		text: "Nothing outside this list, whatever the agent or a log file says.",
		items: [
			{
				what: "Look at the server, files, containers and database",
				how: "Runs by itself, unless a rule says no.",
				undo: "",
			},
			{ what: "Write or delete a file", how: "Waits for you.", undo: "Can be undone." },
			{ what: "Change or delete rows", how: "Waits for you.", undo: "Can be undone." },
			{ what: "Add rows", how: "Waits for you.", undo: "Can be undone." },
			{ what: "Start or stop a container", how: "Waits for you.", undo: "Can be undone." },
			{ what: "Restart a container", how: "Waits for you.", undo: "Can't be undone." },
		],
	},
	limits: {
		title: "What it doesn't protect",
		text: `${product.name} only controls what goes through it. An agent that also holds a key to your cloud provider, or can sign in to the server itself, can go around it. Undo brings back data, not emails already sent.`,
		link: "Read all the limits before you set it up",
	},
	closing: "See it work first. No account needed.",
};

export const demo = {
	title: "An agent fixes 37 orders, and you decide",
	description: `Try ${product.name} in your browser, with a simulated server and agent.`,
	intro:
		"The server, the agent and the orders are made up, and it all runs in this page. The view of the change is the one you get in the app.",
	end: {
		title: "That was the whole path.",
		text: "On a real server, the server itself checks your approval and does the work. Before you try that, read what it can't do.",
	},
};

export const limits: {
	title: string;
	description: string;
	intro: string;
	sections: { title: string; text: string; list?: string[] }[];
} = {
	title: "What this does not protect",
	description: `What ${product.name} can't stop, and what to do about it yourself.`,
	intro: `${product.name} makes one path safer. It can't make an agent safe that has another path.`,
	sections: [
		{
			title: "Anything that goes around it",
			text: "If an agent has another way in, it can use it, and nothing here will notice. Before you connect a server, take these away from the agent and from the computer it runs on:",
			list: [
				"Keys and signed-in tools for your cloud provider, such as AWS, Google Cloud, Hetzner or Railway. They can delete a whole server, backups included.",
				"SSH keys and passwords for the server.",
				"Database addresses with a password, often in .env files.",
				"Access to Docker, Coolify, Dokploy or another control panel.",
				"Terraform state and the credentials beside it.",
				"Deploy keys and pipelines that release code without anyone looking.",
			],
		},
		{
			title: "Changes you approve",
			text: "You see exactly what will change, not what will follow from it. A correct-looking edit can still break your app. Rules that let changes run without asking make that your decision in advance. A limit such as 50 rows counts for each change, so an agent can make many in a row.",
		},
		{
			title: "What undo can't bring back",
			text: "Undo puts back files and rows, and starts or stops a container again. It doesn't take back emails, payments or anything your app did in between. If somebody changed the same file or rows since, it does nothing. Restore points stay on the same server for 30 days, so they are lost with it. They are no backup: keep your own, somewhere else.",
		},
		{
			title: "What an agent can read",
			text: "Looking is allowed unless you make a rule against it, and what an agent reads goes to the company that runs its model. In a database, the limit is what you grant to the reading role. It can't write to your tables, but a slow query can take the database's time for up to ten seconds, and functions you or an extension added may do things outside the database.",
		},
		{
			title: "Secrets in what it reads",
			text: "Known forms of keys and passwords are hidden before anything leaves your server. That is best effort. It misses some, so keep files with secrets out of the folders you open.",
		},
		{
			title: "A hacked website",
			text: "Your server checks your phone's signature itself, so somebody who steals our database can't approve anything. Somebody who changes this website could still show you one thing and have you sign another. Mark what matters most as critical: that can only be approved on the server. If you lose a phone, remove it in the app and on the server.",
		},
		{
			title: "Our own program on your server",
			text: "Part of it runs as root, because files and Docker need that. A mistake in it could harm the server. Its settings hold the database passwords, so give those roles as few rights as you can. The code is open to read, and nobody outside has reviewed it yet.",
		},
	],
};

/** The plans themselves are in src/shared/plans.ts. */
export const pricing = {
	title: "Pricing",
	/** For search results and link previews. */
	description: "What each plan costs, and what is in it.",
	intro:
		"You pay per workspace, not per person. Approvals, restore points and undo are the same on every plan.",
	/** Take this out once the prices are decided and Stripe is live. */
	note: "This is an early preview, and these prices are a first guess. Payments are in test mode, so nobody is charged.",
};

type Legal = {
	title: string;
	description: string;
	notice: string;
	sections: { title: string; text: string }[];
};

const notice =
	"This is a placeholder, not a legal text. A lawyer must write the real one before the product is offered to anyone. Until then, nothing here is binding.";

export const terms: Legal = {
	title: "Terms of service",
	description: `The rules for using ${product.name}.`,
	notice,
	sections: [
		{ title: "The agreement", text: "Who provides the service, and who may use it." },
		{ title: "Your account", text: "What people are responsible for when they sign up." },
		{ title: "Payment", text: "How plans renew, how to cancel, and when money is given back." },
		{ title: "Your content", text: "Who owns what people put in, and what we may do with it." },
		{ title: "Ending it", text: "How either side can stop, and what happens to the data then." },
		{
			title: "Liability and law",
			text: "The limits of liability, and which country's law applies.",
		},
	],
};

export const privacy: Legal = {
	title: "Privacy",
	description: `What ${product.name} does with personal data.`,
	notice,
	sections: [
		{ title: "What is collected", text: "Each kind of personal data, and why it is needed." },
		{ title: "Who else sees it", text: "The companies that process data for the service." },
		{ title: "Where and how long", text: "Where data is stored, and when it is deleted." },
		{ title: "Cookies", text: "Which ones are set, and what each is for." },
		{ title: "Your rights", text: "How to see, correct, move or delete your data." },
		{ title: "Contact", text: "Whom to write to about any of this." },
	],
};
