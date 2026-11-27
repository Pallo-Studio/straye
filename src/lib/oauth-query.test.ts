import { describe, expect, it } from "vitest";
import { signedOAuthQuery } from "./oauth-query";

// The signed MCP sign-in request has to reach Better Auth exactly as it was signed, repeated ba_param included.

const RAW =
  "?response_type=code&client_id=abc&scope=canvas+offline_access&exp=1790794101&ba_iat=1790793501042" +
  "&ba_param=ba_iat&ba_param=ba_param&ba_param=client_id&ba_param=exp&ba_param=response_type&ba_param=scope" +
  "&sig=0WwUTR%2FyTroEZ4zxIcDcKP%3D&utm=extra";

describe("signedOAuthQuery", () => {
  it("keeps the signed parameters and the signature, repeated names and all, and drops the rest", () => {
    const query = new URLSearchParams(signedOAuthQuery(RAW) ?? "");
    expect(query.getAll("ba_param")).toHaveLength(6);
    expect(query.get("sig")).toBe("0WwUTR/yTroEZ4zxIcDcKP=");
    expect(query.get("scope")).toBe("canvas offline_access");
    expect(query.has("utm")).toBe(false);
  });

  it("refuses a query without a signature, and one the router rewrote into a JSON array", () => {
    expect(signedOAuthQuery("?client_id=abc")).toBeNull();
    const rewritten = `?client_id=abc&ba_param=${encodeURIComponent('["client_id","ba_param"]')}&sig=x`;
    expect(signedOAuthQuery(rewritten)).toBeNull();
  });
});
