import { FROST_DAMAGE_F, FROST_MARGIN_F, frostReasons, frostSummary, type FrostPlant } from "@seedplan/core";
import { useFrostTonight } from "../hooks";

/** Shown only when tonight may hurt something in the ground, or when that can't be judged. */
export function FrostTonight() {
  const { data, error } = useFrostTonight();
  if (error) return <p className="warn">Couldn't check for frost tonight: {error}</p>;
  if (!data?.inGround) return null;
  const { low, plants, unknown } = data;
  if (!low) return <p className="warn">There's no forecast for tonight, so frost can't be checked for what's in the ground.</p>;
  const cold = low.plantF <= FROST_DAMAGE_F.tender + FROST_MARGIN_F;
  if (!plants.length) return cold && unknown.length ? <p className="note">{frostSummary(low)} No plant profile, so not judged: {unknown.join(", ")}.</p> : null;
  const at = (risk: FrostPlant["risk"]) => plants.filter((p) => p.risk === risk);
  const list = (ps: FrostPlant[]) => (
    <ul>{ps.map((p) => <li key={p.plantingId}><b>{p.name}</b> in <a href={`#garden/${p.gardenId}:${p.shapeId}`}>{p.bed}</a> <span className="mute">· {p.tolerance}, damaged from about {FROST_DAMAGE_F[p.tolerance]}°F</span></li>)}</ul>
  );
  const frost = at("frost"), close = at("close");
  return (
    <section className="card frostnight" aria-labelledby="frost-tonight">
      <h2 id="frost-tonight">{frost.length ? "Frost risk tonight" : "Close to frost tonight"}</h2>
      <p>{frostSummary(low)}</p>
      {frost.length > 0 && <><h3>Cover or bring in</h3>{list(frost)}</>}
      {close.length > 0 && <><h3>Close: consider covering</h3>{list(close)}</>}
      {unknown.length > 0 && <p className="note">No plant profile, so not judged: {unknown.join(", ")}.</p>}
      <details><summary>Why</summary><ul className="why">{frostReasons(low).map((r) => <li key={r}>{r}</li>)}</ul></details>
    </section>
  );
}
