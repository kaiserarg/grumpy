import { describe, expect, test } from "vitest";
import { Code } from "../src/scan/code.ts";
import { fold, type Lang, lex } from "../src/scan/lex.ts";
import { near, resolve } from "../src/scan/symbols.ts";

const read = (path: string, text: string) => new Code(path, Buffer.from(text));
/** "name first-last" for everything a file defines, in the order it stands. */
const seen = (path: string, text: string) => {
	const code = read(path, text);
	return [...code.symbols.keys()]
		.map((name) => ({ name, lines: code.symbol(name)!.lines! }))
		.sort((a, b) => a.lines[0] - b.lines[0] || b.lines[1] - a.lines[1])
		.map(({ name, lines }) => `${name} ${lines.join("-")}`);
};
const hash = (path: string, text: string, name: string) => read(path, text).symbol(name)?.hash;

describe("TypeScript and JavaScript", () => {
	test("overloads are one symbol, and a brace in a type is not a body", () => {
		const text = `export function f(a: string): string;
export function f(a: number): { b: number };
export function f(a: any): any {
	return a;
}
function g(): Array<{ x: 1 }> { return [] }`;
		expect(seen("a.ts", text)).toEqual(["f 1-5", "g 6-6"]);
		expect(hash("a.ts", text, "f")).not.toBe(hash("a.ts", text.replace("string;", "string | null;"), "f"));
	});

	test("a ! at the end of a line ends the field, and one inside goes on", () => {
		const text = `class A {
	#first = undefined!
	#second = this.#first!
		.name
	run() {}
}`;
		expect(seen("a.ts", text)).toEqual(["A 1-6", "A.#first 2-2", "A.#second 3-4", "A.run 5-5"]);
	});

	test("classes: decorators, fields, accessors, private and computed names", () => {
		const text = `@Component({ selector: "x" })
export default class Foo<T extends { a: number }> extends Bar<{ b: 1 }> implements Baz {
	static #count = 0
	static { Foo.#count = 1 }
	@Input() name?: string = "}"; readonly [Symbol.iterator] = 1
	get value(): number { return 1 }
	set value(v) {}
	async *gen<T>(a = {}): AsyncGenerator<{ a: 1 }> { yield 1 }
	arrow = (e: Event) => { const inner = function () {} }
	if(a: any) { return a / 2 > 1 / 3 }
}`;
		expect(seen("a.ts", text)).toEqual([
			"Foo 1-11",
			"Foo.#count 3-3",
			"Foo.name 5-5",
			"Foo.[Symbol.iterator] 5-5",
			"Foo.value 6-7",
			"Foo.gen 8-8",
			"Foo.arrow.inner 9-9",
			"Foo.arrow 9-9",
			"Foo.if 10-10",
		]);
	});

	test("objects: arrow functions, methods and nested keys have names", () => {
		const text = `const handlers = {
	open: async (a) => { helper({ no: 1 }) },
	close() { return /[/}]/.test("}") },
	"deep key": { port: 8787 },
}
export const useStore = create()((set) => ({ n: 0, inc: () => set((s) => ({ n: s.n + 1 })) }))`;
		expect(seen("a.js", text)).toEqual([
			"handlers 1-5",
			"handlers.open 2-2",
			"handlers.close 3-3",
			"handlers.deep key.port 4-4",
			"handlers.deep key 4-4",
			"useStore 6-6",
			"useStore.n 6-6",
			"useStore.inc 6-6",
		]);
	});

	test("nested functions, and no variables from inside a function", () => {
		const text = `function outer() {
	const limit = 3
	function inner() { const deep = () => 1 }
	return { run() {} }
}`;
		expect(seen("a.ts", text)).toEqual([
			"outer 1-5",
			"outer.inner 3-3",
			"outer.inner.deep 3-3",
			"outer.run 4-4",
		]);
	});

	test("JSX: an apostrophe, a brace and // in its text are only text", () => {
		const text = `export const App = <T,>({ a }: { a: T }) => {
	const onClick = () => {};
	return <a href="//x" onClick={() => { onClick() }}>Don't {a ? <b>{\`won't \${a}}\`}</b> : null} http://x.y/ <br/> it's</a>;
};
function after() { return a < b && c > d }
const last = 1`;
		expect(seen("a.tsx", text)).toEqual(["App 1-4", "App.onClick 2-2", "after 5-5", "last 6-6"]);
	});

	test("no semicolons, several variables, exports by assignment", () => {
		const text = `let a = 1
let b = a
	+ 2
const c = 1, d = { e: 2 }
module.exports.thing = function () {}
Foo.prototype.bar = () => 1
type Shape =
	| { kind: "a" }
	| { kind: "b" }
enum Color { Red = "red", Green }
declare module "x" { export function q(): void }`;
		expect(seen("a.ts", text)).toEqual([
			"a 1-1",
			"b 2-3",
			"c 4-4",
			"d 4-4",
			"d.e 4-4",
			"thing 5-5",
			"Foo.bar 6-6",
			"Shape 7-9",
			"Color 10-10",
			"Color.Red 10-10",
			"Color.Green 10-10",
			"x 11-11",
			"x.q 11-11",
		]);
	});

	test("a formatter changes nothing, an edit does", () => {
		const text = "export const run = (a, b) => { if (a) { return call(a, 'x  y') } }";
		const pretty = `export const run = (
	a,
	b,
) => {
	if (a) {
		return call(
			a,
			'x  y',
		)
	}
}`;
		expect(hash("a.ts", pretty, "run")).toBe(hash("a.ts", text, "run"));
		expect(hash("a.ts", text.replace("x  y", "x y"), "run")).not.toBe(hash("a.ts", text, "run"));
		expect(hash("a.ts", text.replace("call", "/* why */ call"), "run")).not.toBe(hash("a.ts", text, "run"));
	});
});

test("Python: decorators, nesting, both sides of an if, and a def in a string", () => {
	const text = `PORT: int = 8080
CONFIG = {"db": {"host": "x"}}
if WINDOWS:
    def sep(): return 1
else:
    def sep():
        return 2
@decorator(
    a=1)
class Foo(Base):
    x = 1
    @property
    def v(self): return self._v
    async def go(self, a,
  b=(1, 2)):
# a comment at the wrong depth
        def inner(): z = 1
        return """
def fake():
    pass
"""
def last(): pass`;
	expect(seen("a.py", text)).toEqual([
		"PORT 1-1",
		"CONFIG 2-2",
		"CONFIG.db 2-2",
		"CONFIG.db.host 2-2",
		"sep 4-7",
		"Foo 8-21",
		"Foo.x 11-11",
		"Foo.v 12-13",
		"Foo.go 14-21",
		"Foo.go.inner 17-17",
		"last 22-22",
	]);
});

test("Python: what a line belongs to counts, how far it is indented doesn't", () => {
	const text = "def f(a):\n    if a:\n        b()\n    c()\n";
	expect(hash("a.py", "def f(a):\n  if a:\n    b()\n\n  c()\n", "f")).toBe(hash("a.py", text, "f"));
	expect(hash("a.py", "def f(a):\n    if a:\n        b()\n        c()\n", "f")).not.toBe(
		hash("a.py", text, "f"),
	);
});

test("Go: receivers, groups, and interface{} before a body", () => {
	const text = `type Server struct {
	Port, Admin int \`json:"port"\`
	*Embedded
}
const (
	A = iota
	B
)
func (s *Server[T]) Start() (err error) { r := '}'; return nil }
func (Server) Stop() interface{} {
	return \`}\`
}
func Map[T any](a []T, f func(T) T) []T { return nil }`;
	expect(seen("a.go", text)).toEqual([
		"Server 1-4",
		"Server.Port 2-2",
		"Server.Admin 2-2",
		"Server.Embedded 3-3",
		"B 6-7",
		"A 6-6",
		"Server.Start 9-9",
		"Server.Stop 10-12",
		"Map 13-13",
	]);
	// B is 1 because A stands before it.
	expect(hash("a.go", text.replace("iota\n", "iota\n\tNew\n"), "B")).not.toBe(hash("a.go", text, "B"));
});

test("Rust: impl blocks, lifetimes, raw strings, nested comments", () => {
	const text = `#[derive(Debug)]
pub struct Point<'a, T> { pub x: Vec<(i32, T)>, y: &'a str }
impl<'a, T> fmt::Display for Point<'a, T> where T: Clone {
	fn fmt(&self) -> [u8; 4] { let c = '}'; let s = r#"a " } "#; [0; 4] }
}
/* one /* two } */ } */
enum E { A(i32), B { a: i32 } }
macro_rules! hey { ($a:expr) => { $a }; }
mod tests { #[test] fn works() {} }
pub static mut MAX: [u8; 3] = [1, 2, 3];`;
	expect(seen("a.rs", text)).toEqual([
		"Point 1-2",
		"Point.x 2-2",
		"Point.y 2-2",
		"Point.fmt 4-4",
		"E 7-7",
		"E.A 7-7",
		"E.B 7-7",
		"hey 8-8",
		"tests 9-9",
		"tests.works 9-9",
		"MAX 10-10",
	]);
});

test("Java, Kotlin and C#", () => {
	expect(
		seen(
			"A.java",
			`@Entity(name = "x{")
public class A<T extends Comparable<T>> extends B<Map<String, List<T>>> {
	int[] arr = {1, 2};
	public A(int a) { super(a); }
	@Override public <R> List<R> map(Function<T, R> f) throws E { return new L<>() { void anon() {} }; }
	void over(int a) {}
	void over(String a) {}
	enum Color { RED("r") { int f() { return 1; } }, GREEN; private int q; }
	record P(int x) {}
}`,
		),
	).toEqual([
		"A 1-10",
		"A.arr 3-3",
		"A.A 4-4",
		"A.map 5-5",
		"A.over 6-7",
		"A.Color 8-8",
		"A.Color.RED 8-8",
		"A.Color.GREEN 8-8",
		"A.Color.q 8-8",
		"A.P 9-9",
		"A.P.x 9-9",
	]);
	expect(
		seen(
			"a.kt",
			`data class User(val name: String, age: Int = 3) : Base(name) {
	val full: String
		get() = "$name \${if (age > 1) "}" else "{"}"
	companion object { fun make() = User("a", 1) }
}
fun <T> List<T>.second(): T = this[1]
class Empty
class After { fun x() {} }`,
		),
	).toEqual([
		"User 1-5",
		"User.name 1-1",
		"User.full 2-3",
		"User.make 4-4",
		"List.second 6-6",
		"Empty 7-7",
		"After 8-8",
		"After.x 8-8",
	]);
	expect(
		seen(
			"a.cs",
			`namespace A.B;
#region It's
public class Foo<T> : Bar<T> where T : class, new() {
	public int Port { get; set; } = 8080;
	public string Name => $"a{(x ? "}" : "{")}b";
	public async Task<T> Get<U>(U u) where U : struct { var s = @"c:\\"; }
}
record P(int X);`,
		),
	).toEqual(["Foo 3-7", "Foo.Port 4-4", "Foo.Name 5-5", "Foo.Get 6-6", "P 8-8", "P.X 8-8"]);
});

test("C and C++: macros, templates, initialisers, and both sides of an #ifdef", () => {
	const text = `#define MAX_SIZE 100
template <typename T, class U = std::vector<T>>
class EXPORT Foo final : public Bar<T> {
	Q_OBJECT
public:
	Foo() : a(1), b{2}, c{} { x(); }
	virtual ~Foo() = default;
	bool operator==(const Foo& o) const { return true; }
	static constexpr int kMax = 1'000'000;
	unsigned bits : 3;
};
template <typename T> void Foo<T>::slot() { auto s = R"x( } )" )x"; }
typedef struct { int z; } pt_t;
#ifdef X
int both(int a) {
#else
int both() {
#endif
	return 1;
}
int main(int argc, char **argv) { return 0; }`;
	expect(seen("a.cpp", text)).toEqual([
		"MAX_SIZE 1-1",
		"Foo 2-11",
		"Foo.Foo 6-6",
		"Foo.~Foo 7-7",
		"Foo.operator== 8-8",
		"Foo.kMax 9-9",
		"Foo.bits 10-10",
		"Foo.slot 12-12",
		"pt_t 13-13",
		"pt_t.z 13-13",
		"both 15-20",
		"main 21-21",
	]);
});

test("Ruby, PHP and shell", () => {
	expect(
		seen(
			"a.rb",
			`module A
	KEY = Struct.new(:a) do
		def hi = 1
	end
	class Bar < Base
		def self.make(a) = new(a)
		def go(x:, if: nil)
			return unless x
			while x do y end
			s = <<~SQL
				end
			SQL
			puts /end/, "#{x.map { |v| "end" }}"
		end
		def name=(v) @n = v end
	end
end`,
		),
	).toEqual([
		"A 1-17",
		"A.KEY 2-4",
		"A.hi 3-3",
		"A.Bar 5-16",
		"A.Bar.make 6-6",
		"A.Bar.go 7-14",
		"A.Bar.name= 15-15",
	]);
	expect(
		seen(
			"a.php",
			`<p>Don't {</p>
<?php
abstract class User extends Model {
	const MAX = 3;
	protected ?string $name = "it's {$x['a']}";
	public function go(array $a = []): static { return <<<EOT
 } it's
 EOT; }
}
if (!function_exists('helper')) { function helper(&$a) { // }
	return $a; } }`,
		),
	).toEqual(["User 3-9", "User.MAX 4-4", "User.$name 5-5", "User.go 6-8", "helper 10-11"]);
	expect(
		seen(
			"run",
			`#!/usr/bin/env bash
PORT=8080
FOO=1 bar
run-it() {
	case $x in a) echo ;; esac
	cat <<EOF
 } it's
EOF
	echo \${x#\\}}
}
function build { echo "$(echo "}")"; }`,
		),
	).toEqual(["PORT 2-2", "run-it 4-10", "build 11-11"]);
});

test("Markdown, JSON, TOML and YAML", () => {
	expect(seen("a.md", "# Title\n\n## Data `x`\ntext\n### Where\n```\n# no\n```\nOther\n---\nend\n")).toEqual([
		"Title 1-11",
		"Data x 3-8",
		"Data x > Where 5-8",
		"Other 9-11",
	]);
	expect(seen("tsconfig.json", '{ // why\n"a": { "b.c": [1, { "no": 1 }], },\n"d": null }')).toEqual([
		"a 2-2",
		"a.b.c 2-2",
		"d 3-3",
	]);
	expect(
		seen("a.toml", '[deps]\nserde = { version = "1", features = ["a",\n"b"] }\n[[bin]]\nname = "x"'),
	).toEqual([
		"deps 1-3",
		"deps.serde 2-3",
		"deps.serde.features 2-3",
		"deps.serde.version 2-2",
		"bin 4-5",
		"bin.name 5-5",
	]);
	const yaml =
		'on:\n  port: 8787 # c\n  list:\n  - name: x\n  text: |\n    not: key\n\n    more\n  "q k": 3\nlast: 1\n';
	expect(seen("a.yml", yaml)).toEqual([
		"on 1-9",
		"on.port 2-2",
		"on.list 3-4",
		"on.text 5-8",
		"on.q k 9-9",
		"last 10-10",
	]);
});

test("a name can be short, or written as another language would", () => {
	const names = ["Foo.bar", "Baz.bar", "Foo.run", "port"];
	expect(resolve(names, "Foo::run()", "js")).toEqual(["Foo.run"]);
	expect(resolve(names, "run", "js")).toEqual(["Foo.run"]);
	expect(resolve(names, "bar", "js")).toEqual(["Foo.bar", "Baz.bar"]);
	expect(resolve(["Install > Where it lives"], "where-it-lives", "markdown")).toEqual([
		"Install > Where it lives",
	]);
	expect(near(names, "prot")).toEqual(["port"]);
	expect(near(names, "somethingElse")).toEqual([]);
});

test("broken and hostile text ends in time, and never throws", () => {
	const langs = "js python go rust java kotlin csharp c ruby php shell toml".split(" ") as Lang[];
	const files = "tsx py go rs java kt cs cpp rb php sh toml json md yml".split(" ").map((end) => `a.${end}`);
	const nasty = [
		...'( { [ <a `${ #if\n a< => $( ${ "${'.split(" ").map((piece) => piece.repeat(3000)),
		...['f("', "/*", "<<EOF\n", "class {", "def", "\\", "function(", "const {", "= = =", "[[[["],
	];
	const pieces = [..."function a() {|}|)|\"|'|\n|class A|;|=>|:|<|>|@x|impl|=|,|`|/|#".split("|"), "|"];
	let seed = 1;
	const random = (n: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % n;
	};
	for (let i = 0; i < 60; i++) {
		const some = Array.from({ length: 60 }, () => pieces[random(pieces.length)]);
		nasty.push(some.join(random(2) ? " " : ""));
	}
	for (const text of nasty) {
		for (const file of files) expect(read(file, text).symbols).toBeInstanceOf(Map);
		for (const lang of langs) expect(typeof fold(lex(text, lang), 0, text.length)).toBe("string");
	}
}, 60_000);
