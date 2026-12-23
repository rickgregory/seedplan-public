import { useState } from "react";
import { usePlan, useTent, useWeather } from "../hooks";
import { FrostTonight } from "./FrostTonight";
import { Detail, ToDo } from "./PlannerPage";
import { LoadError } from "./Status";
import { TentNow } from "./TentPage";
import { VpdChart } from "./VpdChart";
import { RightNow } from "./WeatherPage";

/** The garden and the grow tent at a glance: current readings, beside what needs doing in the coming month. */
export function HomePage({ openCrop }: { openCrop: (id: string) => void }) {
  const weather = useWeather();
  return (
    <div className="home">
      <div className="wx">
        {weather.error && <LoadError what="the forecast" error={weather.error} loadedAt={weather.loadedAt} retry={weather.reload} />}
        <FrostTonight />
        <RightNow w={weather.data} />
        <Tent />
      </div>
      <Tasks openCrop={openCrop} />
    </div>
  );
}

function Tent() {
  const { data: t, error, loading, loadedAt, reload } = useTent(30_000);
  const failed = error && <LoadError what="the grow tent" error={error} loadedAt={loadedAt} retry={reload} />;
  if (!t) return failed || <p className="mute">{loading ? "Loading the grow tent…" : "No grow tent data."}</p>;
  if (!t.enabled) return <>{failed}<p className="mute">Grow tent monitoring is off. <a href="#settings">Turn it on in Settings</a>.</p></>;
  return (
    <>
      {failed}
      <TentNow t={t} error={error} compact />
      <VpdChart range="24h" />
    </>
  );
}

function Tasks({ openCrop }: { openCrop: (id: string) => void }) {
  const { data: plan, error, loading, loadedAt, reload } = usePlan();
  const [sel, setSel] = useState<number | null>(null);
  const seed = plan?.seeds.find((s) => s.seedId === sel) ?? null;
  return (
    <div className="hometasks">
      {error && <LoadError what="the to-do list" error={error} loadedAt={loadedAt} retry={reload} />}
      {plan ? <ToDo plan={plan} select={setSel} reload={reload} /> : !error && <p className="mute">{loading ? "Building the to-do list…" : "No plan."}</p>}
      {plan && seed && <Detail key={seed.seedId} seed={seed} today={plan.today} openCrop={openCrop} close={() => setSel(null)} />}
    </div>
  );
}
