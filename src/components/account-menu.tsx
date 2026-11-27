import { Avatar, cn, Menu, MenuItem, MenuLabel, MenuPopup, MenuSeparator, MenuTrigger, ThemeSwitch } from "@straye/ui";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { portraitFor } from "~/lib/people";
import { ChevronDownIcon } from "./icons";
import { useMe, useSignOut } from "./signed-in";

/**
 * The account menu: who is signed in, the theme, a passkey, sign out. `extra` adds rows above, which the mobile top
 * bar uses for the navigation the sidebar would otherwise carry.
 */
export function AccountMenu({
  trigger,
  extra,
  compact = false,
}: {
  trigger?: ReactNode;
  extra?: ReactNode;
  compact?: boolean;
}) {
  const me = useMe();
  const navigate = useNavigate();
  const signOut = useSignOut();

  return (
    <Menu>
      <MenuTrigger
        aria-label="Account"
        className={cn(
          "flex min-w-0 cursor-pointer items-center gap-2.5 rounded-control text-left outline-none focus-visible:outline-2 focus-visible:outline-accent",
          !compact && "h-10 px-2 hover:bg-hover data-[popup-open]:bg-hover",
        )}
      >
        {trigger ?? (
          <>
            <Avatar name={me.name} src={portraitFor(me.email)} size={24} ring />
            <span className="truncate text-sm leading-[18px] font-semibold">{me.name}</span>
            <span className="text-text-2">
              <ChevronDownIcon />
            </span>
          </>
        )}
      </MenuTrigger>
      <MenuPopup side="bottom" align={compact ? "end" : "start"} className="w-[248px]">
        <MenuLabel>
          <span className="block truncate font-semibold text-text">{me.name}</span>
          <span className="block truncate">{me.email}</span>
        </MenuLabel>
        {extra}
        <div className="flex h-10 items-center justify-between pr-1 pl-2.5">
          <span className="text-[13px] leading-4 tracking-normal text-text">Theme</span>
          <ThemeSwitch />
        </div>
        <MenuSeparator />
        <MenuItem onClick={() => navigate({ to: "/add-passkey" })}>Add a passkey</MenuItem>
        <MenuItem onClick={signOut}>Sign out</MenuItem>
      </MenuPopup>
    </Menu>
  );
}
