import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { cx } from "@/components/ui/primitives";
import { Providers } from "@/components/providers";
import { GlobeView } from "@/components/world/globe-view";
import { scene } from "@/components/world/scene";
import { PlaceSearch } from "@/components/world/search";
import { FIRST, type Place } from "@/lib/world/places";
import { world } from "@/lib/world/queries";
import { GLOBE, SEARCH } from "./anywhere";

export default function AnywhereSearch() {
  return (
    <Providers>
      <Inside />
    </Providers>
  );
}

function Inside() {
  const router = useRouter();
  // The browser has this page already, but would have to wait for one with the place in its link.
  const go = (place: Place) => {
    scene.visit = place;
    router.push("/world");
  };
  const { data } = useQuery(world.now());
  return (
    <>
      <PlaceSearch near={FIRST} onPick={go} className={cx(SEARCH, "z-10")} />
      <GlobeView place={FIRST} now={data} onPick={go} className={GLOBE} />
    </>
  );
}
