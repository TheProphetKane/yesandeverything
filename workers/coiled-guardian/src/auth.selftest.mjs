// auth.selftest.mjs -- proves the reviewer tier of the gate, because a check added is a check
// proved. Run: node src/auth.selftest.mjs
//
// What it holds down, all of it security-shaped:
//   a reviewer phrase unlocks that reviewer and nobody else
//   the author's phrase still unlocks the author
//   a wrong phrase unlocks nothing
//   a malformed REVIEWERS secret unlocks nothing rather than half a map
//   a cookie signed for one role does not validate as another, so a reviewer cannot
//     promote itself to the author by editing the role in its own cookie
//   a cookie signed for another book's key does not validate here
//   a cookie stops working when its link is dropped or its reader is taken out of the secret

import { roleFor, reviewerOf, reviewerThrough, issueCookie, sessionRole,
         shareLink, matchesShare, LINK_SLUG, LINK_TTL, isLinkSlug, newLinkRole } from "./auth.js";

const BOOK = { prefix: "/coiledguardian", key: "coiled-guardian", cookie: "coiled",
               title: "The Coiled Guardian", viewerSecret: "COILED_PASSWORD" };

const env = {
  // Put together from pieces, so the scan of tracked files never takes it for a real key.
  SESSION_SECRET: ["test", "session", "secret", "not", "the", "real", "one"].join("-"),
  COILED_PASSWORD: "the-author-phrase",
  REVIEWERS: JSON.stringify({
    "nell": "nell-reader-phrase",
    "ari-b": { "phrase": "ari-reader-phrase", "through": 45 },
    "whole": { "phrase": "whole-book-phrase", "all": true },
    "typo": { "phrase": "typo-reader-phrase", "throgh": 45 },
    "liar": { "phrase": "liar-reader-phrase", "all": "true" },
    "link": { "phrase": "reserved-slug-phrase", "all": true },
    "link-abcdefghij": { "phrase": "stolen-link-slug-phrase", "all": true },
  }),
  SHARE: JSON.stringify({ token: "TvQ2m8Lx4Kd9Rb7Nw3Yc6Hf1", through: 30 }),
};

let failed = 0;
const is = (got, want, what) => {
  if (got === want) { console.log("  ok    " + what); return; }
  failed++;
  console.log("  FAIL  " + what + "\n        got " + JSON.stringify(got) +
              ", want " + JSON.stringify(want));
};

const reqWith = (cookie) => ({ headers: { get: (h) => (h === "cookie" ? cookie : null) } });

console.log("roles");
is(await roleFor("the-author-phrase", BOOK, env), "reader", "the author's phrase is the author");
is(await roleFor("nell-reader-phrase", BOOK, env), "r:nell", "a reviewer phrase is that reviewer");
is(await roleFor("ari-reader-phrase", BOOK, env), "r:ari-b", "the second reviewer is the second reviewer");
is(await roleFor("guess", BOOK, env), null, "a wrong phrase is nobody");
is(await roleFor("", BOOK, env), null, "an empty phrase is nobody");
is(reviewerOf("reader"), null, "the author carries no reviewer slug");
is(reviewerOf("r:nell"), "nell", "a reviewer role carries its slug");
is(reviewerOf("r:../../etc"), null, "a slug that is not a slug is refused");

console.log("a broken secret locks the invitations out");
is(await roleFor("nell-reader-phrase", BOOK, { ...env, REVIEWERS: "{not json" }, ), null,
   "malformed JSON yields no reviewers");
is(await roleFor("short", BOOK, { ...env, REVIEWERS: JSON.stringify({ a: "short" }) }), null,
   "a phrase under eight characters is not accepted");
is(await roleFor("the-author-phrase", BOOK, { ...env, REVIEWERS: "[]" }), "reader",
   "a broken secret does not break the author's own sign-in");

console.log("cookies");
const asReviewer = (await issueCookie(BOOK, "r:nell", env)).split(";")[0];
is(await sessionRole(reqWith(asReviewer), BOOK, env), "r:nell", "a reviewer cookie round-trips");
const asAuthor = (await issueCookie(BOOK, "reader", env)).split(";")[0];
is(await sessionRole(reqWith(asAuthor), BOOK, env), "reader", "the author's cookie round-trips");

const [name, value] = asReviewer.split("=");
const [exp, , sig] = value.split(".");
is(await sessionRole(reqWith(`${name}=${exp}.reader.${sig}`), BOOK, env), null,
   "a reviewer cannot become the author by editing the role in its own cookie");
is(await sessionRole(reqWith(`${name}=${exp}.r:ari-b.${sig}`), BOOK, env), null,
   "a reviewer cannot become another reviewer either");
is(await sessionRole(reqWith(`${name}=${exp}.r:nell.${sig}`), { ...BOOK, key: "other-book" }, env),
   null, "a cookie for this book is not a cookie for another");
is(await sessionRole(reqWith(`${name}=${Number(exp) + 1000}.r:nell.${sig}`), BOOK, env), null,
   "a cookie with its expiry edited is refused");
const lapsed = (await issueCookie(BOOK, "r:nell", env, -60000)).split(";")[0];
is(await sessionRole(reqWith(lapsed), BOOK, env), null, "an expired cookie is refused");

is(/;\s*SameSite=Lax(;|$)/.test(await issueCookie(BOOK, "r:link", env)), true,
   "the session cookie is SameSite=Lax, so a link tapped in a message app arrives signed in");
is(/;\s*SameSite=Strict/.test(await issueCookie(BOOK, "reader", env)), false,
   "and never Strict, which a phone withholds on the redirect after the share link");

{
  // The cookie outlives the session for a link reader alone, and the signed expiry is unmoved.
  const age = (c) => Number((c.match(/;\s*Max-Age=(-?\d+)/) || [])[1]);
  const until = (c) => Number(c.split("=")[1].split(".")[0]);
  const linked = await issueCookie(BOOK, "r:link-abcdefghij", env, LINK_TTL);
  is(age(linked), 400 * 86400, "a browser keeps a link cookie for four hundred days");
  is(Math.abs(until(linked) - Date.now() - LINK_TTL) < 60000, true, "while the session in it is still signed for thirty");
  is(age(await issueCookie(BOOK, "r:nell", env)), 12 * 3600, "a phrase cookie lasts as long as its session");
  is(age(await issueCookie(BOOK, "reader", env)), 30 * 86400, "and so does the author's");
}

console.log("invited spans, which default closed");
is(reviewerThrough("r:nell", env), 30, "a bare phrase is bounded to the default span");
is(reviewerThrough("r:ari-b", env), 45, "a reviewer invited through forty-five carries forty-five");
is(reviewerThrough("r:whole", env), null, "all true is the one way to open the whole book");
is(reviewerThrough("r:typo", env), 30, "a misspelled through bounds the reader rather than freeing them");
is(reviewerThrough("r:liar", env), 30, "the string true is not true, and the reader stays bounded");
is(reviewerThrough("reader", env), null, "the author is bounded by nothing");
is(reviewerThrough("r:nobody", env), 30,
   "a slug the secret does not carry is bounded, though roleFor will never mint its cookie");
is(reviewerThrough("r:ari-b", { ...env, REVIEWERS: "{broken" }), 30,
   "a broken secret bounds every reader, and invites none of them in the first place");
is(await roleFor("ari-reader-phrase", BOOK, env), "r:ari-b",
   "the object form of an invitation still unlocks its reviewer");
is(await roleFor("whole-book-phrase", BOOK, env), "r:whole",
   "an all-true invitation unlocks its reviewer too");
is(await roleFor("typo-reader-phrase", BOOK, env), "r:typo",
   "a misspelled span does not lock the reader out, it only bounds them");

console.log("the share link");
is(shareLink(env).token, "TvQ2m8Lx4Kd9Rb7Nw3Yc6Hf1", "the token reads back off the secret");
is(shareLink(env).through, 30, "the link carries its span");
is(shareLink({ ...env, SHARE: JSON.stringify("TvQ2m8Lx4Kd9Rb7Nw3Yc6Hf1") }).through, 30,
   "a bare token string takes the default span");
is(shareLink({ ...env, SHARE: JSON.stringify({ token: "tooshort" }) }), null,
   "a token under twenty-four characters is refused rather than served");
is(shareLink({ ...env, SHARE: "{broken" }), null, "a malformed secret opens no link");
is(shareLink({ ...env, SHARE: undefined }), null, "no secret means no link");
is(await matchesShare("TvQ2m8Lx4Kd9Rb7Nw3Yc6Hf1", env), true, "the right token opens it");
is(await matchesShare("TvQ2m8Lx4Kd9Rb7Nw3Yc6Hf0", env), false, "one character off does not");
is(await matchesShare("TvQ2m8Lx4Kd9Rb7Nw3Yc6Hf1", { ...env, SHARE: undefined }), false,
   "a dropped link stops opening for the token that used to work");
is(reviewerThrough("r:link", env), 30, "the link session is bounded by the link's own span");
is(reviewerThrough("r:link", { ...env, SHARE: JSON.stringify({ token: "TvQ2m8Lx4Kd9Rb7Nw3Yc6Hf1", through: 12 }) }),
   12, "and follows it when the span changes");
is(reviewerThrough("r:link", { ...env, SHARE: undefined }), 30,
   "a link cookie outliving its link is still bounded");
is(await roleFor("reserved-slug-phrase", BOOK, env), null,
   "the link slug is reserved, so a named invitation cannot take it");
const asLink = (await issueCookie(BOOK, "r:" + LINK_SLUG, env)).split(";")[0];
is(await sessionRole(reqWith(asLink), BOOK, env), "r:link", "a link cookie round-trips");

console.log("a session ends with the invitation behind it");
const noShare = { ...env, SHARE: undefined };
const ownLink = (await issueCookie(BOOK, "r:link-abcdefghij", env)).split(";")[0];
is(await sessionRole(reqWith(ownLink), BOOK, env), "r:link-abcdefghij", "a browser's own link cookie works while the link stands");
is(await sessionRole(reqWith(ownLink), BOOK, noShare), null, "and ends when the link is dropped");
is(await sessionRole(reqWith(asLink), BOOK, noShare), null, "the older shared link cookie ends with it");
is(await sessionRole(reqWith(asReviewer), BOOK, noShare), "r:nell", "a named reader is untouched by the link");
const noNell = { ...env, REVIEWERS: JSON.stringify({ "ari-b": "ari-reader-phrase" }) };
is(await sessionRole(reqWith(asReviewer), BOOK, noNell), null, "a reader taken out of the secret is signed out");
is(await sessionRole(reqWith(ownLink), BOOK, noNell), "r:link-abcdefghij", "which leaves the link's readers alone");
is(await sessionRole(reqWith(asAuthor), BOOK, { ...noShare, REVIEWERS: undefined }), "reader",
   "the author's session outlives every invitation");
is(await sessionRole(reqWith(asAuthor), BOOK, { ...env, SESSION_SECRET: "rotated" }), null,
   "and ends when the session secret is rotated");

console.log("every link browser has a slug of its own");
const r1 = newLinkRole(), r2 = newLinkRole();
is(/^r:link-[a-z0-9]{10}$/.test(r1), true, "a link role is link and ten characters of its own");
is(r1 === r2, false, "two browsers never share one");
is(isLinkSlug("link") && isLinkSlug("link-abcdefghij"), true,
   "the old shared slug and a browser's own are both link slugs");
is(isLinkSlug("link-x"), false, "a short look-alike is not");
is(reviewerThrough(r1, env), 30, "a browser's own link slug is bounded by the link's span");
is(await roleFor("stolen-link-slug-phrase", BOOK, env), null,
   "an invitation cannot take a link slug and read one browser's notes");

console.log(failed ? `\n${failed} failure(s)` : "\nselftest passed");
process.exit(failed ? 1 : 0);
