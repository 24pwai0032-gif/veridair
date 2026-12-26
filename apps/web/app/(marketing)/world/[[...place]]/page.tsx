import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Providers } from "@/components/providers";
import {
  cityOf,
  countryName,
  findCities,
  FIRST,
  idIn,
  inOtherLetters,
  linkTo,
  otherNames,
} from "@/lib/world/places";
import { WorldPage } from "./view";

type Props = { params: Promise<{ place?: string[] }> };

/** The start is made with the app, and a page for any other place when somebody first asks for it. */
export const generateStaticParams = () => [{ place: [] }];

/** A part of the link as somebody typed it. Next.js may have decoded it already. */
function decoded(part: string) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** The number of the place in the link. The page without any starts in Peshawar. */
async function idFrom(params: Props["params"]): Promise<number> {
  const { place = [] } = await params;
  if (!place.length) return FIRST.id;
  const id = idIn(place[0]);
  if (id !== null && place.length === 1) return id;
  // Somebody may have typed only the name.
  const name = decoded(place[0]!);
  const [city] = findCities(name, 1, inOtherLetters(name) ? await otherNames() : undefined);
  if (city && place.length === 1) redirect(linkTo(city));
  notFound();
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const city = cityOf(await idFrom(params));
  return {
    title: city ? `Air in ${city.name}, ${countryName(city.country)}` : "Air anywhere",
    description:
      "Fine dust in the air of any town on Earth, in 3D, with what each number rests on and the range it could really be in.",
  };
}

export default async function Page({ params }: Props) {
  await idFrom(params);
  return (
    <Providers>
      <WorldPage />
    </Providers>
  );
}
