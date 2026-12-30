import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/** Addresses inside this machine, this network or a cloud provider's own services. */
const blocked = new BlockList();
for (const [network, prefix] of [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
    ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [["::", 127], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) blocked.addSubnet(network, prefix, "ipv6");

function isPublicAddress(address: string): boolean {
    // An IPv4 address written as IPv6 is checked against the IPv4 rules by BlockList.
    return !blocked.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

/** Whether a link given by a user leads to the public internet. A public name can still point inside. */
export async function isPublicUrl(value: string): Promise<boolean> {
    let url: URL;
    try { url = new URL(value); } catch { return false; }
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (isIP(host)) return isPublicAddress(host);
    if (!host.includes(".") || /\.(local|internal|localhost|home\.arpa)$/.test(host)) return false;
    const addresses = await lookup(host, { all: true }).catch(() => []);
    return addresses.length > 0 && addresses.every(({ address }) => isPublicAddress(address));
}
