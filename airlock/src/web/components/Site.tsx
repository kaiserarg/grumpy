import type { ReactNode } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { product } from "@/content";
import { useMe } from "@/lib/me";
import { useTitle } from "@/lib/page";
import { quietLink } from "@/lib/utils";
import { SkipLink } from "./SkipLink";
import { ThemeSelect } from "./ThemeSelect";

/** The frame around the public pages: name, pricing and sign-in on top, the small print below. */
export function Site({ title, children }: { title?: string; children: ReactNode }) {
	const { me, loading } = useMe();
	useTitle(title);
	return (
		<div className="mx-auto flex min-h-svh max-w-5xl flex-col px-4 md:px-8">
			<SkipLink />
			<header className="flex h-16 items-center justify-between gap-4">
				<Link to="/" className={`${quietLink} truncate font-semibold tracking-tight`}>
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
				<nav
					aria-label="Small print"
					className="order-last flex w-full gap-6 sm:order-none sm:w-auto"
				>
					<Link to="/limits" className={quietLink}>
						Limits
					</Link>
					<Link to="/terms" className={quietLink}>
						Terms
					</Link>
					<Link to="/privacy" className={quietLink}>
						Privacy
					</Link>
					<Link to="/contact" className={quietLink}>
						Contact
					</Link>
				</nav>
				<ThemeSelect />
			</footer>
		</div>
	);
}
