// One Durable Object for each visitor address. It counts requests in one place, and hashes passwords,
// which takes more processor time than Cloudflare's free plan gives a normal Worker request.
import { DurableObject } from "cloudflare:workers";
import { countHit, limitFor, type Bucket } from "./limits";
import { checkPassword, hashPassword } from "./passwords";

export class Guard extends DurableObject<Env> {
  async allow(bucket: Bucket): Promise<boolean> {
    const r = countHit((await this.ctx.storage.get<number[]>(bucket)) ?? [], bucket);
    if (r.ok) {
      await this.ctx.storage.put(bucket, r.hits);
      // Forget this visitor once every window has passed.
      await this.ctx.storage.setAlarm(Date.now() + Math.max(...(["teacher", "note", "auth"] as const).map((b) => limitFor(b).windowMs)));
    }
    return r.ok;
  }
  async alarm() {
    await this.ctx.storage.deleteAll();
  }
  hash(pw: string) {
    return hashPassword(pw);
  }
  check(pw: string, stored: string) {
    return checkPassword(pw, stored);
  }
}
