const ADMIN_TABS = {
  tastings: {
    label: "Tastings",
    items: [
      { label: "Tastings", href: "/admin/tastings" },
      { label: "History", href: "/admin/tastings/history" },
    ],
  },
  judging: {
    label: "BJCP Judging",
    items: [
      { label: "Sessions", href: "/admin/judging" },
      { label: "Solo", href: "/admin/judging/solo" },
      { label: "History", href: "/admin/judging/history" },
    ],
  },
  "keg-room": {
    label: "Keg Room",
    items: [
      { label: "Filled Kegs", href: "/admin/keg-room" },
      { label: "History", href: "/admin/keg-room?state=ended" },
    ],
  },
  equipment: {
    label: "Equipment",
    items: [
      { label: "Kegs", href: "/admin/keg-room/kegs" },
      { label: "Other equipment", href: "/admin/equipment" },
    ],
  },
  logs: {
    label: "Activity log",
    items: [
      { label: "Activity log", href: "/admin/logs" },
      { label: "Admin sessions", href: "/admin/logs/sessions" },
      { label: "Retention", href: "/admin/logs/retention" },
    ],
  },
} as const;

export interface AdminTabs {
  readonly label: string;
  readonly items: readonly {
    readonly label: string;
    readonly href: string;
    readonly current: boolean;
  }[];
}

/** Link tabs for a section with sibling pages; `currentHref` is one of that section's tab hrefs. */
export function adminTabs(section: keyof typeof ADMIN_TABS, currentHref: string): AdminTabs {
  const tabs = ADMIN_TABS[section];
  return {
    label: tabs.label,
    items: tabs.items.map((item) => ({ ...item, current: item.href === currentHref })),
  };
}
