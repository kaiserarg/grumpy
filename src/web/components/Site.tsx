import { type ReactNode, useEffect } from "react";
import { Link, useLocation } from "react-router";
import { Button } from "@/components/ui/button";
import { product } from "@/content";
import { useMe } from "@/lib/me";
import { useTitle } from "@/lib/page";
import { ThemeSelect } from "./ThemeSelect";

const link =
	"rounded-sm outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50";

/** The frame around the public pages: name, pricing and sign-in on top, the small print below. */
export function Site({ title, children }: { title?: string; children: ReactNode }) {
	const { me, loading } = useMe();
	const { pathname } = useLocation();
	useTitle(title);
	// A new page starts at its top.
	useEffect(() => {
		scrollTo(0, 0);
	}, [pathname]);
	return (
		<div className="mx-auto flex min-h-svh max-w-5xl flex-col px-4 md:px-8">
			<a
				href="#content"
				className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
			>
				Skip to content
			</a>
			<header className="flex h-16 items-center justify-between gap-4">
				<Link to="/" className={`${link} truncate font-semibold tracking-tight`}>
					{product.name}
				</Link>
				<nav aria-label="Main" className="flex items-center gap-1">
					<Button variant="ghost" asChild>
						<Link to="/pricing">Pricing</Link>
					</Button>
					{/* Kept in place but unseen until it's known which buttons fit. */}
					<div className={loading ? "invisible flex gap-1" : "flex gap-1"}>
						{me ? (
							<Button asChild>
								<Link to="/">Open the app</Link>
							</Button>
						) : (
							<>
								<Button variant="ghost" asChild>
									<Link to="/login">Sign in</Link>
								</Button>
								<Button asChild>
									<Link to="/signup">Sign up</Link>
								</Button>
							</>
						)}
					</div>
				</nav>
			</header>
			<main id="content" tabIndex={-1} className="flex-1 outline-none">
				{children}
			</main>
			<footer className="mt-24 flex flex-wrap items-center gap-x-6 gap-y-3 border-t py-6 text-sm text-muted-foreground">
				<span className="mr-auto">{product.name}</span>
				<Link to="/terms" className={link}>
					Terms
				</Link>
				<Link to="/privacy" className={link}>
					Privacy
				</Link>
				<Link to="/contact" className={link}>
					Contact
				</Link>
				<ThemeSelect />
			</footer>
		</div>
	);
}
