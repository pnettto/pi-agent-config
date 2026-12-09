// Studio selections and palette additions. Runtime metadata stays outside strict theme JSON.

/** Single heading for every thinking block, collapsed or expanded, in all moods. */
export const THINKING_LABEL = "░▒▓ thinking ▓▒░";

// Keep picker order aligned with Mood Studio: warm/light through quiet paper,
// then slate and navy through near-black and bronze.
export const MOODS = [
  {
    "name": "paper-lantern",
    "label": "Paper Lantern",
    "blurb": "A luminous amber canvas and cool grape ink; its deeper prompt strip is the strongest visual boundary in the chat.",
    "appearance": "light",
    "frame": "open",
    "bg": "#f7d575",
    "thinkBg": "#fff8db",
    "thinkInk": "#4d3553",
    "diffAddedBg": "#dce5aa",
    "diffRemovedBg": "#fcd4b5",
    "plainUserInk": true
  },
  {
    "name": "apricot-terracotta",
    "label": "Apricot Terracotta",
    "blurb": "Apricot paper with sage thinking, terracotta rules, and a wine-colored prompt.",
    "appearance": "light",
    "frame": "rule",
    "bg": "#ffe1a8",
    "thinkBg": "#c9cba3",
    "thinkInk": "#39412d",
    "diffAddedBg": "#dfeac0",
    "diffRemovedBg": "#ffd9c9",
    "plainUserInk": true
  },
  {
    "name": "ticket-booth",
    "label": "Ticket Booth",
    "blurb": "Cream ticket stock, crimson stamps, and dashed lines between tool steps.",
    "appearance": "light",
    "frame": "log",
    "bg": "#fff9e9",
    "thinkBg": "#f1e7c9",
    "thinkInk": "#68452d",
    "diffAddedBg": "#dff4dc",
    "diffRemovedBg": "#ffe2e2"
  },
  {
    "name": "candy-shop",
    "label": "Candy Shop",
    "blurb":
      "Raspberry, butter, mint and lilac. Tool calls sit on lilac stock, with raspberry headings and inked state labels.",
    "appearance": "light",
    "frame": "slab",
    "bg": "#fff3d4",
    "thinkBg": "#ebdbff",
    "thinkInk": "#57327c",
    "diffAddedBg": "#e0e7d6",
    "diffRemovedBg": "#fbdad8",
  },
  {
    "name": "lavender-marigold",
    "label": "Lavender Marigold",
    "blurb": "Lavender paper and a marigold prompt, with sage notes and plum headings.",
    "appearance": "light",
    "frame": "slab",
    "bg": "#c3bef7",
    "thinkBg": "#dbe6d9",
    "thinkInk": "#304637",
    "diffAddedBg": "#c5dbe2",
    "diffRemovedBg": "#e8cbe8"
  },
  {
    "name": "cut-paper",
    "label": "Cut Paper",
    "blurb": "Offset salmon, lilac, and mint blocks make each speaker easy to spot.",
    "appearance": "light",
    "frame": "slab",
    "bg": "#f9f3ea",
    "thinkBg": "#e9dff5",
    "thinkInk": "#583875",
    "diffAddedBg": "#ddf2dc",
    "diffRemovedBg": "#fde0e3"
  },
  {
    "name": "blush-sage",
    "label": "Blush & Sage",
    "blurb": "Cream canvas, a pink prompt, sage tool cards, and slate text.",
    "appearance": "light",
    "frame": "open",
    "bg": "#ffe5b1",
    "thinkBg": "#b0b495",
    "thinkInk": "#222b24",
    "diffAddedBg": "#dfecc4",
    "diffRemovedBg": "#ffdbcc"
  },
  {
    "name": "unbleached-linen",
    "label": "Unbleached Linen",
    "blurb": "Flax-colored paper, an umber prompt, and a lighter thinking block.",
    "appearance": "light",
    "frame": "open",
    "bg": "#e2ddd0",
    "thinkBg": "#fefefd",
    "thinkInk": "#464133",
    "diffAddedBg": "#d3e8d1",
    "diffRemovedBg": "#f4d8d9",
    "plainUserInk": true
  },
  {
    "name": "olive-ochre",
    "label": "Olive & Ochre",
    "blurb": "Ivory paper with a deep olive prompt, sage thinking, and warm ochre tools.",
    "appearance": "light",
    "frame": "rail",
    "bg": "#fefae0",
    "thinkBg": "#e2e5cb",
    "thinkInk": "#283618",
    "diffAddedBg": "#dff5d8",
    "diffRemovedBg": "#ffe3df",
    "plainUserInk": true
  },
  {
    "name": "shell-claret",
    "label": "Shell & Claret",
    "blurb": "Nearly neutral shell paper with a deep wine accent and chalky thinking block.",
    "appearance": "light",
    "frame": "open",
    "bg": "#ded7d4",
    "thinkBg": "#f9f8f7",
    "thinkInk": "#483f3d",
    "diffAddedBg": "#d1e6d3",
    "diffRemovedBg": "#f2d5da",
    "plainUserInk": true
  },
  {
    "name": "newsprint",
    "label": "Newsprint",
    "blurb":
      "Black ink, white stock. A bold masthead, marginal thinking notes and a compact ruled tool ledger.",
    "appearance": "light",
    "frame": "rule",
    "bg": "#fffefa",
    "thinkBg": "#f1efe9",
    "thinkInk": "#4a4b45",
    "diffAddedBg": "#dbebdb",
    "diffRemovedBg": "#f8dcde",
  },
  {
    "name": "graphite-draft",
    "label": "Graphite Draft",
    "blurb":
      "Pencil graphite rather than black or navy. Orange construction marks, a dimensional title block and outlined tool specimens.",
    "appearance": "dark",
    "frame": "rail",
    "bg": "#30312f",
    "thinkBg": "#383741",
    "thinkInk": "#d7d9c9",
    "diffAddedBg": "#264034",
    "diffRemovedBg": "#492c35",
  },
  {
    "name": "smoky-navy",
    "label": "Smoky Navy",
    "blurb": "Blue-black on the canvas with pewter lettering and a quiet steel-blue accent.",
    "appearance": "dark",
    "frame": "open",
    "bg": "#262a34",
    "thinkBg": "#4e566c",
    "thinkInk": "#d2d4da",
    "diffAddedBg": "#283c36",
    "diffRemovedBg": "#433238",
    "plainUserInk": true
  },
  {
    "name": "night-museum",
    "label": "Night Museum",
    "blurb": "Warm captions on a black gallery wall. Tool calls read like exhibit labels.",
    "appearance": "dark",
    "frame": "open",
    "bg": "#111314",
    "thinkBg": "#181a1b",
    "thinkInk": "#d5cebf",
    "diffAddedBg": "#20332a",
    "diffRemovedBg": "#3a282b"
  },
  {
    "name": "ember-cellar",
    "label": "Ember Cellar",
    "blurb": "Purple-black canvas, an oxblood prompt, green-black thinking, and bronze tool panels.",
    "appearance": "dark",
    "frame": "open",
    "bg": "#0d060f",
    "thinkBg": "#1e2824",
    "thinkInk": "#dce5dc",
    "diffAddedBg": "#1e2e28",
    "diffRemovedBg": "#392329"
  },
] as const;
export type MoodName = typeof MOODS[number]["name"];
export const moodByName = (name?: string) => MOODS.find((m) => m.name === name);
