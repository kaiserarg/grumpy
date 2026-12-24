/**
 * Every word on the public pages. The product isn't chosen yet, so most of this is a placeholder:
 * replace it here and nowhere else. Keep it true: no invented customers, quotes or numbers.
 */
export const product = {
	name: "Product",
	description: "One sentence that says what the product does and who it is for.",
	/** Where it lives, such as "https://example.com". Search engines get a sitemap once this is set. */
	url: "",
};

export const landing = {
	headline: "Say what the product does in one plain line.",
	promise:
		"Follow it with a sentence or two about who it is for, and what gets easier for them once they use it.",
	/** A screenshot of the product. Leave it out until there is a real one. */
	picture: undefined as { src: string; alt: string; width: number; height: number } | undefined,
	/** These are true of the app as it stands. Put the product's own points above them. */
	features: {
		title: "Made to be shared with your team",
		items: [
			{
				title: "Bring people in with a link",
				text: "Send an invite link. Whoever opens it makes an account and lands in your workspace.",
			},
			{
				title: "Decide who can change things",
				text: "Owners and admins manage people and settings. Members get on with the work.",
			},
			{
				title: "See what changed",
				text: "Every workspace keeps a record of who did what, and when.",
			},
			{
				title: "Leave when you like",
				text: "Delete your account yourself, from your account page. You don't have to ask.",
			},
		],
	},
	closing: "Start with a workspace of your own.",
};

/** The plans themselves are in src/shared/plans.ts. */
export const pricing = {
	title: "Pricing",
	/** For search results and link previews. */
	description: "What each plan costs, and what is in it.",
	intro: "You pay per workspace, not per person. Start free and change plan when you need to.",
	/** Take this out once the real prices are decided. */
	note: "These plans and prices are examples. The real ones haven't been decided.",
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
