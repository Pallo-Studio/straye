/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as accessKeys from "../accessKeys.js";
import type * as agentGrants from "../agentGrants.js";
import type * as assets from "../assets.js";
import type * as auth from "../auth.js";
import type * as billing from "../billing.js";
import type * as blobs from "../blobs.js";
import type * as comments from "../comments.js";
import type * as crons from "../crons.js";
import type * as docClone from "../docClone.js";
import type * as docOps from "../docOps.js";
import type * as docOpsData from "../docOpsData.js";
import type * as docStore from "../docStore.js";
import type * as docWork from "../docWork.js";
import type * as emailSmtp from "../emailSmtp.js";
import type * as emails_invite from "../emails/invite.js";
import type * as emails_layout from "../emails/layout.js";
import type * as emails_mention from "../emails/mention.js";
import type * as emails_resetPassword from "../emails/resetPassword.js";
import type * as emails_verifyEmail from "../emails/verifyEmail.js";
import type * as favorites from "../favorites.js";
import type * as files from "../files.js";
import type * as folders from "../folders.js";
import type * as fonts from "../fonts.js";
import type * as guests from "../guests.js";
import type * as http from "../http.js";
import type * as icons from "../icons.js";
import type * as invites from "../invites.js";
import type * as lib_access from "../lib/access.js";
import type * as lib_assets from "../lib/assets.js";
import type * as lib_blobStore from "../lib/blobStore.js";
import type * as lib_cloneAssets from "../lib/cloneAssets.js";
import type * as lib_crypto from "../lib/crypto.js";
import type * as lib_delivery from "../lib/delivery.js";
import type * as lib_docLoad from "../lib/docLoad.js";
import type * as lib_docPool from "../lib/docPool.js";
import type * as lib_env from "../lib/env.js";
import type * as lib_events from "../lib/events.js";
import type * as lib_exportLinks from "../lib/exportLinks.js";
import type * as lib_features from "../lib/features.js";
import type * as lib_files from "../lib/files.js";
import type * as lib_fontMeta from "../lib/fontMeta.js";
import type * as lib_grants from "../lib/grants.js";
import type * as lib_invites from "../lib/invites.js";
import type * as lib_keys from "../lib/keys.js";
import type * as lib_libraryData from "../lib/libraryData.js";
import type * as lib_limits from "../lib/limits.js";
import type * as lib_mcpCloud from "../lib/mcpCloud.js";
import type * as lib_mcpHttp from "../lib/mcpHttp.js";
import type * as lib_mcpLocalHttp from "../lib/mcpLocalHttp.js";
import type * as lib_mcpOps from "../lib/mcpOps.js";
import type * as lib_oauth from "../lib/oauth.js";
import type * as lib_people from "../lib/people.js";
import type * as lib_perfGuard from "../lib/perfGuard.js";
import type * as lib_plans from "../lib/plans.js";
import type * as lib_projectIcons from "../lib/projectIcons.js";
import type * as lib_projectIdentity from "../lib/projectIdentity.js";
import type * as lib_publish from "../lib/publish.js";
import type * as lib_r2 from "../lib/r2.js";
import type * as lib_roomToken from "../lib/roomToken.js";
import type * as lib_seed from "../lib/seed.js";
import type * as lib_storage from "../lib/storage.js";
import type * as lib_syncAccess from "../lib/syncAccess.js";
import type * as lib_syncWire from "../lib/syncWire.js";
import type * as lib_teams from "../lib/teams.js";
import type * as lib_text from "../lib/text.js";
import type * as lib_thumbnails from "../lib/thumbnails.js";
import type * as libraries from "../libraries.js";
import type * as limits from "../limits.js";
import type * as live from "../live.js";
import type * as mcp from "../mcp.js";
import type * as mcpLocal from "../mcpLocal.js";
import type * as mcpTools from "../mcpTools.js";
import type * as members from "../members.js";
import type * as mentions from "../mentions.js";
import type * as onboarding from "../onboarding.js";
import type * as organisations from "../organisations.js";
import type * as perfSeed from "../perfSeed.js";
import type * as perfSeedData from "../perfSeedData.js";
import type * as projectImages from "../projectImages.js";
import type * as purge from "../purge.js";
import type * as render from "../render.js";
import type * as rooms from "../rooms.js";
import type * as sharing from "../sharing.js";
import type * as sync from "../sync.js";
import type * as syncSchema from "../syncSchema.js";
import type * as syncWork from "../syncWork.js";
import type * as teams from "../teams.js";
import type * as thumbnailWork from "../thumbnailWork.js";
import type * as transfers from "../transfers.js";
import type * as uploads from "../uploads.js";
import type * as uploadsNode from "../uploadsNode.js";
import type * as usage from "../usage.js";
import type * as versionState from "../versionState.js";
import type * as versions from "../versions.js";
import type * as workspaces from "../workspaces.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  accessKeys: typeof accessKeys;
  agentGrants: typeof agentGrants;
  assets: typeof assets;
  auth: typeof auth;
  billing: typeof billing;
  blobs: typeof blobs;
  comments: typeof comments;
  crons: typeof crons;
  docClone: typeof docClone;
  docOps: typeof docOps;
  docOpsData: typeof docOpsData;
  docStore: typeof docStore;
  docWork: typeof docWork;
  emailSmtp: typeof emailSmtp;
  "emails/invite": typeof emails_invite;
  "emails/layout": typeof emails_layout;
  "emails/mention": typeof emails_mention;
  "emails/resetPassword": typeof emails_resetPassword;
  "emails/verifyEmail": typeof emails_verifyEmail;
  favorites: typeof favorites;
  files: typeof files;
  folders: typeof folders;
  fonts: typeof fonts;
  guests: typeof guests;
  http: typeof http;
  icons: typeof icons;
  invites: typeof invites;
  "lib/access": typeof lib_access;
  "lib/assets": typeof lib_assets;
  "lib/blobStore": typeof lib_blobStore;
  "lib/cloneAssets": typeof lib_cloneAssets;
  "lib/crypto": typeof lib_crypto;
  "lib/delivery": typeof lib_delivery;
  "lib/docLoad": typeof lib_docLoad;
  "lib/docPool": typeof lib_docPool;
  "lib/env": typeof lib_env;
  "lib/events": typeof lib_events;
  "lib/exportLinks": typeof lib_exportLinks;
  "lib/features": typeof lib_features;
  "lib/files": typeof lib_files;
  "lib/fontMeta": typeof lib_fontMeta;
  "lib/grants": typeof lib_grants;
  "lib/invites": typeof lib_invites;
  "lib/keys": typeof lib_keys;
  "lib/libraryData": typeof lib_libraryData;
  "lib/limits": typeof lib_limits;
  "lib/mcpCloud": typeof lib_mcpCloud;
  "lib/mcpHttp": typeof lib_mcpHttp;
  "lib/mcpLocalHttp": typeof lib_mcpLocalHttp;
  "lib/mcpOps": typeof lib_mcpOps;
  "lib/oauth": typeof lib_oauth;
  "lib/people": typeof lib_people;
  "lib/perfGuard": typeof lib_perfGuard;
  "lib/plans": typeof lib_plans;
  "lib/projectIcons": typeof lib_projectIcons;
  "lib/projectIdentity": typeof lib_projectIdentity;
  "lib/publish": typeof lib_publish;
  "lib/r2": typeof lib_r2;
  "lib/roomToken": typeof lib_roomToken;
  "lib/seed": typeof lib_seed;
  "lib/storage": typeof lib_storage;
  "lib/syncAccess": typeof lib_syncAccess;
  "lib/syncWire": typeof lib_syncWire;
  "lib/teams": typeof lib_teams;
  "lib/text": typeof lib_text;
  "lib/thumbnails": typeof lib_thumbnails;
  libraries: typeof libraries;
  limits: typeof limits;
  live: typeof live;
  mcp: typeof mcp;
  mcpLocal: typeof mcpLocal;
  mcpTools: typeof mcpTools;
  members: typeof members;
  mentions: typeof mentions;
  onboarding: typeof onboarding;
  organisations: typeof organisations;
  perfSeed: typeof perfSeed;
  perfSeedData: typeof perfSeedData;
  projectImages: typeof projectImages;
  purge: typeof purge;
  render: typeof render;
  rooms: typeof rooms;
  sharing: typeof sharing;
  sync: typeof sync;
  syncSchema: typeof syncSchema;
  syncWork: typeof syncWork;
  teams: typeof teams;
  thumbnailWork: typeof thumbnailWork;
  transfers: typeof transfers;
  uploads: typeof uploads;
  uploadsNode: typeof uploadsNode;
  usage: typeof usage;
  versionState: typeof versionState;
  versions: typeof versions;
  workspaces: typeof workspaces;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("../betterAuth/_generated/component.js").ComponentApi<"betterAuth">;
  presence: import("@convex-dev/presence/_generated/component.js").ComponentApi<"presence">;
  batchedReplay: import("@convex-dev/batched-replay/_generated/component.js").ComponentApi<"batchedReplay">;
  docWork: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"docWork">;
  r2: import("@convex-dev/r2/_generated/component.js").ComponentApi<"r2">;
  actionRetrier: import("@convex-dev/action-retrier/_generated/component.js").ComponentApi<"actionRetrier">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
};
