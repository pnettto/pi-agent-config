// Selected studies II + III. Runtime metadata stays outside strict theme JSON.

/** Single heading for every thinking block, collapsed or expanded, in all moods. */
export const THINKING_LABEL = "░▒▓ thinking ▓▒░";

export const MOODS = [
  {
    "name": "green-phosphor",
    "label": "Green Phosphor",
    "blurb":
      "A green-on-black machine. Numbered command logs instead of cards; thinking lives in a dashed buffer.",
    "appearance": "dark",
    "frame": "log",
    "bg": "#020a04",
    "thinkBg": "#020a04",
    "thinkInk": "#9be6a2",
  },
  {
    "name": "newsprint",
    "label": "Newsprint",
    "blurb":
      "Black ink, white stock. A bold masthead, marginal thinking notes and a compact ruled tool ledger.",
    "appearance": "light",
    "frame": "rule",
    "bg": "#fffefa",
    "thinkBg": "#fffefa",
    "thinkInk": "#4a4b45",
  },
  {
    "name": "amber-terminal",
    "label": "Amber Terminal",
    "blurb":
      "A dense amber transcript. Timestamps, semicolon notes, and one reverse-video failure flag.",
    "appearance": "dark",
    "frame": "log",
    "bg": "#160d02",
    "thinkBg": "#160d02",
    "thinkInk": "#dfb570",
  },
  {
    "name": "candy-shop",
    "label": "Candy Shop",
    "blurb":
      "Raspberry, butter, mint and lilac. Big flat color blocks give every tool state its own wrapper.",
    "appearance": "light",
    "frame": "slab",
    "bg": "#fff3d4",
    "thinkBg": "#ebdbff",
    "thinkInk": "#57327c",
  },
  {
    "name": "blueprint",
    "label": "Blueprint",
    "blurb":
      "Unmistakable cobalt and white. Crosshair registration, dashed notes and numbered construction frames.",
    "appearance": "dark",
    "frame": "double",
    "bg": "#113ba4",
    "thinkBg": "#113ba4",
    "thinkInk": "#d2e3ff",
  },
  {
    "name": "zen-ink",
    "label": "Zen Ink",
    "blurb":
      "No cards. No colored panels. Generous space, a quiet thinking aside, and only the marks you need.",
    "appearance": "light",
    "frame": "open",
    "bg": "#f5f4ed",
    "thinkBg": "#f5f4ed",
    "thinkInk": "#5c6656",
  },
  {
    "name": "field-notes",
    "label": "Field Notes",
    "blurb":
      "Khaki stock with olive ink. A bound field journal: an objective, a penciled plan, four observations.",
    "appearance": "light",
    "frame": "ledger",
    "bg": "#ded3a9",
    "thinkBg": "#d0c296",
    "thinkInk": "#4c4a31",
  },
  {
    "name": "lavender-letterpress",
    "label": "Lavender Letterpress",
    "blurb":
      "Pale lavender paper, deep plum ink. Centered marginalia and fine, restrained execution keylines.",
    "appearance": "light",
    "frame": "double",
    "bg": "#eee5f8",
    "thinkBg": "#eee5f8",
    "thinkInk": "#71517e",
  },
  {
    "name": "redline",
    "label": "Redline",
    "blurb":
      "White drafting stock with decisive red annotations. Thinking becomes a revision memo; tools get red index marks.",
    "appearance": "light",
    "frame": "rail",
    "bg": "#f8f8f5",
    "thinkBg": "#f8f8f5",
    "thinkInk": "#6a4b50",
  },
  {
    "name": "ocean-depths",
    "label": "Ocean Depths",
    "blurb":
      "A descent through ink, teal and indigo. Thinking is an undercurrent; tool results nest below the surface.",
    "appearance": "dark",
    "frame": "rail",
    "bg": "#03151f",
    "thinkBg": "#192840",
    "thinkInk": "#bfcdf5",
  },
  {
    "name": "chalkboard",
    "label": "Chalkboard",
    "blurb":
      "Dusty green, chalk-white text and lemon marks. Thinking is a working equation; tools are four steps in the proof.",
    "appearance": "dark",
    "frame": "rule",
    "bg": "#183b31",
    "thinkBg": "#183b31",
    "thinkInk": "#d5dec0",
  },
  {
    "name": "risograph",
    "label": "Risograph",
    "blurb":
      "Ultramarine and vermilion on uncoated stock. Heavy registration bars, an overprint-colored thought block, blunt tool edges.",
    "appearance": "light",
    "frame": "slab",
    "bg": "#f5e8c9",
    "thinkBg": "#f4d4b8",
    "thinkInk": "#754637",
  },
  {
    "name": "punch-card",
    "label": "Punch Card",
    "blurb":
      "Manila card stock and black-brown ink. A perforated gutter, fixed record fields and a densely ruled execution register.",
    "appearance": "light",
    "frame": "ledger",
    "bg": "#e6d1a4",
    "thinkBg": "#e6d1a4",
    "thinkInk": "#67513a",
  },
  {
    "name": "porcelain",
    "label": "Porcelain",
    "blurb":
      "Milk-white porcelain with blue ink. A double-line rim, a centered title plate and a cool blue thinking inset.",
    "appearance": "light",
    "frame": "double",
    "bg": "#f5f8ff",
    "thinkBg": "#e1ebff",
    "thinkInk": "#435d88",
  },
  {
    "name": "thermal-receipt",
    "label": "Thermal Receipt",
    "blurb":
      "A narrow roll of warm white. Dashed tear lines, itemized tools, no color at all; the final answer is the total.",
    "appearance": "light",
    "frame": "rule",
    "bg": "#f9f8ef",
    "thinkBg": "#f9f8ef",
    "thinkInk": "#54544a",
  },
  {
    "name": "wine-cellar",
    "label": "Wine Cellar",
    "blurb":
      "Deep oxblood, parchment lettering and brass rules. Thinking reads like a tasting note; tool results form a quiet cellar ledger.",
    "appearance": "dark",
    "frame": "double",
    "bg": "#330d1e",
    "thinkBg": "#330d1e",
    "thinkInk": "#debdc9",
  },
  {
    "name": "bauhaus",
    "label": "Bauhaus",
    "blurb":
      "Bone white with primary red, blue and yellow. An asymmetric title, a yellow planning tile and modular tool blocks.",
    "appearance": "light",
    "frame": "slab",
    "bg": "#f2eddb",
    "thinkBg": "#f5d567",
    "thinkInk": "#5e5025",
  },
  {
    "name": "graphite-draft",
    "label": "Graphite Draft",
    "blurb":
      "Pencil graphite rather than black or navy. Orange construction marks, a dimensional title block and outlined tool specimens.",
    "appearance": "dark",
    "frame": "rail",
    "bg": "#30312f",
    "thinkBg": "#30312f",
    "thinkInk": "#d7d9c9",
  },
  {
    "name": "darkroom",
    "label": "Darkroom",
    "blurb":
      "Black, silver and a safelight-red mark. A paper-white thinking negative sits above a contact sheet of four tool exposures.",
    "appearance": "dark",
    "frame": "rule",
    "bg": "#111213",
    "thinkBg": "#e4e1d6",
    "thinkInk": "#333536",
  },
  {
    "name": "mariner",
    "label": "Mariner",
    "blurb":
      "Sailcloth, deep navy and a red pencil. A ship-log masthead, a port-side thinking marker and coordinate-stamped operations.",
    "appearance": "light",
    "frame": "rule",
    "bg": "#efece0",
    "thinkBg": "#dce4e3",
    "thinkInk": "#526271",
  },
  {
    "name": "obsidian-gold",
    "label": "Obsidian & Gold",
    "blurb":
      "True black with champagne-gold rules. Airy centered thinking and almost unframed operations—ornament only where it earns its place.",
    "appearance": "dark",
    "frame": "open",
    "bg": "#090909",
    "thinkBg": "#090909",
    "thinkInk": "#cec2a6",
  },
] as const;
export type MoodName = typeof MOODS[number]["name"];
export const moodByName = (name?: string) => MOODS.find((m) => m.name === name);
