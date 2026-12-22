// The main numbers of the simulation, with their units and where they come from. Damage curves are in crew.ts, plant
// curves in curves.ts, event lengths in events.ts and job times in index.ts: those are our own choices too.
// `tuned: false`: read in the named source, or plain arithmetic on it (the note says which).
// `tuned: true`: our own choice or estimate. `note` says why, and names a source when one guided the choice.
// NASA gives crew and crop rates per Earth day. The simulation multiplies by `daysPerSol` once, where a rate is used.

export type Parameter = {
  name: string;
  value: number;
  unit: string;
  source: string | null;
  url: string | null;
  tuned: boolean;
  note: string;
};

const BVAD = ['NASA BVAD Rev 2, 2022', 'https://ntrs.nasa.gov/api/citations/20210024855/downloads/BVAD_2.15.22-final.pdf'] as const;
const STD = ['NASA-STD-3001 Vol 2 Rev F', 'https://standards.nasa.gov/system/files/tmp/NASA-STD-3001%20Vol%202%20Rev%20F.pdf'] as const;
const BROECKER = ['Broecker 1996, GSA Today 6(7)', 'https://www.geosociety.org/gsatoday/archive/6/7/pdf/i1052-5173-6-7-sci.pdf'] as const;
const USDA_POTATO = ['USDA FoodData Central 170026, raw potato', 'https://fdc.nal.usda.gov/food-details/170026/nutrients'] as const;
const USDA_SOY = ['USDA FoodData Central 174270, soybeans', 'https://fdc.nal.usda.gov/food-details/174270/nutrients'] as const;
const MARS_SUN = ['Appelbaum and Flood 1989, NASA TM-102299', 'https://ntrs.nasa.gov/api/citations/19890018252/downloads/19890018252.pdf'] as const;
const COREY = ['Corey 1990, soybean stand gas exchange, NASA KSC', 'https://ntrs.nasa.gov/api/citations/19910010713/downloads/19910010713.pdf'] as const;
const TIBBITTS = ['Tibbitts, Cao and Wheeler 1994, NASA CR', 'https://ntrs.nasa.gov/api/citations/19950005536/downloads/19950005536.pdf'] as const;
const EPA = ['US EPA, Carbon Dioxide as a Fire Suppressant, Appendix B', 'https://www.epa.gov/sites/production/files/2015-06/documents/co2report.pdf'] as const;
const LUNAR = ['Lunar Palace 365 preprint, 2021', 'https://www.biorxiv.org/content/10.1101/2021.01.12.426282.full.pdf'] as const;
const NELSON = ['Nelson and others 1994, Adv. Space Res. 14(11)', 'https://ecotechnics.edu/wp-content/uploads/2026/06/6ASR-Bio-2-atmospheric-dynamics-1994.pdf'] as const;

type Source = readonly [string, string | null];
const sourced = (name: string, value: number, unit: string, [source, url]: Source, note = ''): Parameter => ({ name, value, unit, source, url, tuned: false, note });
const tuned = (name: string, value: number, unit: string, note: string): Parameter => ({ name, value, unit, source: null, url: null, tuned: true, note });

const DEFINITIONS = {
  // Time and place
  daysPerSol: sourced('Length of a sol', 1.0275, 'Earth days', MARS_SUN, 'Turns NASA rates per day into rates per sol.'),
  orbitEccentricity: sourced('Eccentricity of the orbit of Mars', 0.093377, 'ratio', MARS_SUN, 'Makes sunlight rise and fall by about a fifth over the year.'),
  yearSols: sourced('Mars year', 669, 'sols', MARS_SUN),
  outsideC: tuned('Outside temperature, mean over a sol', -45, '°C', 'Between the daily high near 0 and low near -70 measured by Curiosity (NASA PIA16913). The mean is our estimate.'),

  siteDim: tuned('Dimmest site', 0.6, 'times the usual sunlight', 'Sites differ in latitude and slope. Set by the number of the dome.'),
  siteBright: tuned('Sunniest site', 1.4, 'times the usual sunlight', 'See the dimmest site.'),

  // Dome
  domeRadiusM: tuned('Dome radius', 10.2, 'm', 'A half sphere of 2,220 m3 over 327 m2 of floor. At this size most air problems build over 10 to 40 seconds.'),
  startPressureKPa: tuned('Air pressure at the start', 101.3, 'kPa', 'Sea level on Earth. NASA also accepts thinner air, but this gives a fair margin.'),
  startO2KPa: tuned('Oxygen at the start', 21.2, 'kPa', 'The same 20.9% as outdoor air on Earth.'),
  startCO2KPa: tuned('CO2 at the start', 0.12, 'kPa', 'Inside the 0.1 to 0.2 kPa that crops like best (NASA BVAD).'),
  bedAreaM2: tuned('Crop beds', 220, 'm2', 'Lunar Palace 1 fed four people 73% of their food from 120 m2. A soil bed yields less, so this farm is larger.'),
  leakPerSol: sourced('Slow leak of a closed dome', 0.00028, 'of the air per sol', NELSON, 'Biosphere 2 lost at most 10% per year. The value per sol is arithmetic on that.'),

  // Crew
  o2PerKcal: sourced('Oxygen used per kcal burned', 2.93e-4, 'kg', BVAD, '0.895 kg per person per day at 3,054 kcal.'),
  co2PerKcal: sourced('CO2 breathed out per kcal burned', 3.55e-4, 'kg', BVAD, '1.085 kg per person per day at 3,054 kcal.'),
  activeFactor: sourced('Activity factor of a working crew', 1.25, 'ratio', STD, 'Used in the energy formulas for men and women. The lowest value is 1.0.'),
  activityDropLoss: tuned('Weight loss at which people move as little as possible', 0.2, 'of body mass', 'The activity factor falls from 1.25 to 1.0 on the way there. The slope is an estimate.'),
  metabolicSlowing: sourced('Slower metabolism after long hunger', 0.03, 'less energy', ['Weyer and others 2000, Am J Clin Nutr 72', 'https://simoc.space/wp-content/uploads/2018/09/BIOSPHERE2_Energy_metabolism.pdf'], 'Measured in the Biosphere 2 crew: 6%, or 3% once their lower activity is taken out. The game counts activity on its own.'),
  kcalPerKg: tuned('Energy in a kilogram of lost weight', 7000, 'kcal', 'The rule of thumb is 7,700 (Hall 2008), which is too high for lean people.'),
  starvationLoss: tuned('Weight loss that kills', 0.4, 'of body mass', 'Stricter than the known limit near a body mass index of 12, since the crew must work.'),
  proteinNeed: sourced('Average protein need', 0.65, 'g per kg per day', ['Rand, Pellett and Young 2003, Am J Clin Nutr 77', 'https://pubmed.ncbi.nlm.nih.gov/12499330/']),
  proteinSafe: sourced('Safe protein intake', 0.83, 'g per kg per day', ['Rand, Pellett and Young 2003, Am J Clin Nutr 77', 'https://pubmed.ncbi.nlm.nih.gov/12499330/']),
  proteinDamage: tuned('Health lost with no protein at all', 0.004, 'per sol', 'Damage rates are estimates. No source gives one.'),
  fatShare: tuned('Fat the crew needs', 0.1, 'of energy', 'The Biosphere 2 crew stayed active on 9 to 11%. No lethal minimum was found.'),
  fatDamage: tuned('Health lost with no fat at all', 0.003, 'per sol', 'Gives soybeans their purpose. Estimate.'),
  healing: tuned('Health regained when all is well', 0.025, 'per sol', 'Estimate. Two months of good air heal a bad scare.'),
  lungWaterKPa: sourced('Water vapour in the lungs', 6.27, 'kPa', STD, 'Thin air is worse than its oxygen content suggests. 47 mmHg.'),
  o2ComfortKPa: sourced('Oxygen in the lungs that people accept for good', 16.9, 'kPa', STD, '127 mmHg. Below it, work slows.'),
  o2HarmKPa: tuned('Oxygen in the lungs where harm starts', 14.2, 'kPa', 'Close to the 15.2 kPa in dry air below which NASA allows no stay at all (BVAD).'),
  o2WearKPa: tuned('Oxygen in the lungs where harm grows', 12, 'kPa', 'Biosphere 2 was near 11.5 at its worst: exhausted, but alive.'),
  o2SevereKPa: tuned('Oxygen in the lungs where harm turns fast', 9.5, 'kPa', 'The highest towns on Earth are near 9.9.'),
  o2DeadlyKPa: tuned('Oxygen in the lungs that kills within sols', 6.5, 'kPa', 'Pilots have 3 to 5 minutes at this level. Slowed, so that you can react.'),
  co2StuffyKPa: sourced('CO2 where NASA sees complaints', 0.4, 'kPa', BVAD, 'Design limit. Work slows a little above it.'),
  co2HarmKPa: tuned('CO2 where harm starts', 1.0, 'kPa', 'NASA requires action at 1.01 kPa. The damage rate is an estimate.'),
  co2SevereKPa: sourced('CO2: headache and short breath at rest', 3.0, 'kPa', EPA, '3% at sea level.'),
  co2DeadlyKPa: sourced('CO2: people pass out within minutes', 7.0, 'kPa', EPA, '7 to 10% at sea level.'),
  decompressionKPa: sourced('Lowest pressure for a long stay', 34.5, 'kPa', STD),
  coldHarmC: tuned('Air temperature where cold harms the crew', 10, '°C', 'NASA keeps crews at 18 to 27. Damage below 10 is an estimate.'),

  // Crops
  potatoGrowth: sourced('Potato growth in good conditions', 0.03008, 'kg dry per m2 per day', BVAD),
  soyGrowth: sourced('Soybean growth in good conditions', 0.01134, 'kg dry per m2 per day', BVAD),
  realism: tuned('Soil beds compared with NASA hydroponics', 0.8, 'of the yield', 'The large NASA chamber reached about 80% of the nominal yield (Wheeler).'),
  potatoO2: sourced('Oxygen made per kg of potato plant', 1.07, 'kg', BVAD, 'Dry mass. Division of two table values.'),
  soyO2: sourced('Oxygen made per kg of soybean plant', 1.23, 'kg', BVAD, 'Dry mass. Division of two table values.'),
  potatoCarbon: sourced('Carbon in potato plants', 0.41, 'of dry mass', BVAD),
  soyCarbon: sourced('Carbon in soybean plants', 0.46, 'of dry mass', BVAD),
  soyBeanCarbon: tuned('Carbon in the beans alone', 0.53, 'of dry mass', 'Beans are oily, so richer in carbon than the plant. The plant total stays 0.46.'),
  potatoHarvest: sourced('Eatable part of a potato plant', 0.7, 'of dry mass', BVAD, 'Falls with heat: none at 28 °C (Tibbitts 1994).'),
  soyHarvest: sourced('Eatable part of a soybean plant', 0.4, 'of dry mass', BVAD),
  potatoHeatStop: sourced('Air temperature at which potatoes set no tubers', 28, '°C', TIBBITTS, 'They still make oxygen.'),
  potatoKcal: sourced('Energy in potatoes', 3700, 'kcal per kg dry', USDA_POTATO, '770 kcal per kg fresh, 79.2% water.'),
  soyKcal: sourced('Energy in soybeans', 4880, 'kcal per kg dry', USDA_SOY, '4,460 kcal per kg, 8.5% water.'),
  potatoProtein: sourced('Protein in potatoes', 99, 'g per kg dry', USDA_POTATO),
  soyProtein: sourced('Protein in soybeans', 399, 'g per kg dry', USDA_SOY),
  potatoFat: sourced('Fat in potatoes', 4, 'g per kg dry', USDA_POTATO),
  soyFat: sourced('Fat in soybeans', 218, 'g per kg dry', USDA_SOY),
  lightNeutral: tuned('Light at which crops only just break even', 3.5, 'mol per m2 per sol', 'Below it, crops use oxygen. Soybeans measured 3.3 to 4.5 (Corey 1990).'),
  lightNominal: sourced('Light at the nominal yield', 28, 'mol per m2 per day', BVAD),
  lightMax: tuned('Light above which growth stops rising', 32, 'mol per m2 per sol', 'Potatoes level off near 34 (Tibbitts 1994).'),
  co2CompensationPa: sourced('CO2 below which crops stop growing', 7, 'Pa', COREY, 'About 70 ppm at sea level. Measured on soybeans; used for potatoes too.'),
  co2HalfPa: tuned('How sharply crops feel a lack of CO2', 15, 'Pa', 'Fitted between the NASA growth model and the soybean stand of Corey.'),
  cropDelay: tuned('Time from growth to food', 45, 'sols', 'NASA: tubers start at day 45 and are dug at day 138, so new growth waits 0 to 93 days. This is close to the middle.'),
  replantRate: tuned('Beds changed from one crop to the other', 0.012, 'of all beds per sol', 'Beds are changed as they are harvested. A crop takes 97 to 132 days.'),
  canopyGrow: tuned('Time for leaves to grow back', 28, 'sols', 'Potatoes take about 40 days to cover the ground. A little faster for play.'),
  canopyFade: tuned('Time for leaves to thin out', 20, 'sols', 'Estimate.'),
  nutrientUse: tuned('Nutrients taken up by crops', 0.0016, 'of the full store per kg dry', 'Without compost the soil runs poor in about 150 to 250 sols.'),
  nutrientReturn: tuned('Nutrients returned by compost', 0.0042, 'of the full store per kg dry', 'Over half can be recovered (NASA BVAD). The scale is an estimate.'),
  nutrientBase: tuned('Nutrients freed by the soil itself', 0.0007, 'of the full store per sol', 'Estimate.'),
  startNutrients: tuned('Nutrients at the start', 0.85, 'of the full store', 'The beds begin rich, as in Biosphere 2.'),

  // Soil
  bulkCarbon: sourced('Carbon in the soil', 42, 'kg per m2', NELSON, '540 t over 12,700 m2 in Biosphere 2.'),
  soilO2: sourced('Oxygen used by the soil', 0.01, 'kg per m2 per day', BROECKER, '4,000 mol per day in Biosphere 2, divided by its area.'),
  startLabileKg: tuned('Easy carbon in fresh soil', 240, 'kg', 'Compost that microbes eat first. The soil uses about 5 kg of oxygen per sol more at the start than at the end. Biosphere 2 also lost oxygen fastest at first.'),
  labileSols: tuned('Time for microbes to use up that carbon', 140, 'sols', 'In Biosphere 2 the fast phase lasted about four months.'),
  soilLeast: tuned('Quietest soil', 0.1, 'times Biosphere 2', 'Every dome has its own soil, set by its number, so that no fixed setting suits them all.'),
  soilMost: tuned('Most active soil', 3, 'times Biosphere 2', 'Farm beds made about half of the respiration of Biosphere 2, so farm soil was far above its average. The number itself is an estimate.'),
  soilSettleSols: tuned('Time the soil takes to show its character', 60, 'sols', 'Every dome starts with the same soil activity and drifts to its own, which leaves time to look around.'),
  q10: tuned('Soil activity per 10 °C of warmth', 2.4, 'times', 'The usual figure for soils. We saw it only in a search summary, so it counts as an estimate.'),
  compostMaxKg: tuned('Compost dug in at full dial', 2.2, 'kg dry per sol', 'More than the beds give back as waste, so full dial cannot last.'),
  compostSols: tuned('Time for compost to rot', 12, 'sols', 'Fast, so that you can see what the dial does.'),
  tilling: tuned('Extra soil activity from digging, full dial', 0.4, 'more', 'Digging lets air into the soil. The size is an estimate.'),
  startResidueKg: tuned('Plant waste stored at the start', 300, 'kg dry', 'Feeds the compost before the first harvests.'),
  residueCarbon: tuned('Carbon in plant waste', 0.41, 'of dry mass', 'As for potato plants (NASA BVAD).'),

  // Concrete
  concreteAreaM2: tuned('Bare concrete inside', 900, 'm2', 'Floor, paths and the foundation wall. Chosen so that the concrete matters in a dome this small.'),
  concreteRate: sourced('CO2 taken by concrete', 1.4e-6, 'kg per m2 per sol per ppm', BROECKER, '0.4 mol per day per ppm in Biosphere 2, divided by its ground area. The game applies it to each m2 of concrete. Its author calls the curve a good guess.'),
  concreteFresh: tuned('Fresh concrete compared with the average', 2.4, 'times', 'Uptake slows as the carbonated skin grows. The average above is over two years.'),
  concreteSkin: tuned('Carbonated share at which uptake has halved', 0.06, 'of capacity', 'Diffusion through a growing skin. Estimate.'),
  concreteCapacity: tuned('CO2 the concrete can hold', 4, 'kg per m2', 'Biosphere 2 took about 2.6 per m2 of ground and was not full.'),
  sealing: tuned('Uptake left after sealing', 0.1, 'of the rate', 'No source found for a sealed wall. Assumption.'),

  // Power and heat
  panelAreaM2: tuned('Solar panels', 480, 'm2', 'On an average site they run the lamps at about 80%, and little else. Sets the difficulty.'),
  panelEfficiency: sourced('Panel efficiency', 0.28, 'of sunlight', BVAD, 'One of the listed options for Mars.'),
  sunKWh: tuned('Sunlight on flat ground, clear sky', 3.4, 'kWh per m2 per sol', 'Tables for Viking 1 give 3.34 to 3.88 (Appelbaum and Flood 1989).'),
  dustPerSol: sourced('Dust settling on the panels', 0.002, 'of output per sol', ['Lorenz and others 2021, Planet. Space Sci. 207, abstract', 'https://doi.org/10.1016/j.pss.2021.105337']),
  batteryKWh: tuned('Battery', 2600, 'kWh', 'Lasts through most of a storm if the lamps are turned down.'),
  startBattery: tuned('Battery charge at the start', 0.7, 'of capacity', 'Our choice.'),
  baseKWh: tuned('Fans, pumps and water recycling', 40, 'kWh per sol', 'About 1.6 kW. Our assumption.'),
  lampMol: tuned('Lamp light at full dial', 16, 'mol per m2 per sol', 'With clear sun this reaches the nominal light.'),
  lampEfficacy: sourced('Light made by LED lamps', 2.8, 'µmol per J', ['Kusuma, Pattison and Bugbee 2020', 'https://pmc.ncbi.nlm.nih.gov/articles/PMC7105460/']),
  lampDelivery: sourced('Lamp light that reaches the leaves', 0.8, 'of the light', BVAD),
  sunMol: tuned('Sunlight on the beds, clear sky', 15, 'mol per m2 per sol', 'NASA gives up to 30 outside. We assume 40 to 50% gets through.'),
  scrubberKWh: sourced('Power for the scrubber', 3, 'kWh per kg CO2', ['Perry, Franks and Knox 1997, NASA TM-108541', 'https://ntrs.nasa.gov/api/citations/19970034574/downloads/19970034574.pdf'], 'The unit on the space station: 2.7 to 3.0.'),
  scrubberRate: tuned('Scrubber capacity', 14, 'kg CO2 per sol', 'Two or three units like the one on the space station, which takes 4.2 to 6.5 kg per day.'),
  scrubberHalfKPa: tuned('CO2 at which the scrubber works at half its pace', 0.04, 'kPa', 'Its beds fill slowly when CO2 is thin. Estimate.'),
  electrolysisKWh: sourced('Power to make oxygen from water', 10, 'kWh per kg O2', ['NASA, SAE 2008-01-1962', 'https://ntrs.nasa.gov/api/citations/20080036243/downloads/20080036243.pdf'], 'Division of measured power and output: 9.3 to 10.3.'),
  electrolysisMaxKg: tuned('Electrolysis at full dial', 10, 'kg O2 per sol', 'Close to the full output of the unit on the space station, 9.2 per day.'),
  electrolysisWater: sourced('Water per kg of oxygen', 1.125, 'kg', ['Chemistry', null], '18 g of water give 16 g of oxygen.'),
  shellU: tuned('Heat loss through the dome', 0.3, 'W per m2 per K', 'No source found for a clear dome on Mars. Assumes layers and a night curtain.'),
  sunHeat: tuned('Sunlight on the dome that ends as heat', 0.25, 'of sunlight', 'Half gets through; half of that is lost again at night. Estimate.'),
  heatPump: tuned('Heat per unit of power, heat pump', 2, 'times', 'Estimate for a pump that works against -45 °C.'),
  heaterMaxKWh: tuned('Heating power, limit', 220, 'kWh per sol', 'Our choice.'),
  heatStore: tuned('Heat held by soil, water and air', 70, 'kWh per °C', 'About 60 t of wet soil and water take part.'),
  setpointC: tuned('Target air temperature', 20, '°C', 'A compromise: potatoes like 16 to 20 °C, soybeans 22 to 26.'),
  ventKWh: tuned('Extra heat lost when too warm', 200, 'kWh per sol per °C', 'The night curtain stays open above 20.5 °C. Estimate.'),

  // Food and water
  startFoodKcal: tuned('Food in store at the start', 2_000_000, 'kcal', 'About 230 sols for four on short rations. The farm must grow the rest.'),
  startFoodProtein: tuned('Protein in the stored food', 33, 'g per 1,000 kcal', '13% of energy, within the NASA goal of 12 to 15%.'),
  startFoodFat: tuned('Fat in the stored food', 34, 'g per 1,000 kcal', '31% of energy, as in NASA menus.'),
  startFoodCarbon: tuned('Carbon in the stored food', 1.08e-4, 'kg per kcal', 'Close to that of soybeans.'),
  spoilPerSol: tuned('Food that spoils', 0.0006, 'of the store per sol', 'Estimate.'),
  startWaterL: tuned('Water at the start', 6000, 'litres', 'Enough for full electrolysis during the whole run, with nothing to spare.'),
  waterLossL: tuned('Water lost in recycling', 1.6, 'litres per sol', 'Nearly all water is recovered. The rest is an estimate.'),
  metabolicWater: sourced('Water made by the body', 1.6e-4, 'kg per kcal', BVAD, '0.49 kg per day at 3,054 kcal.'),

  // Events and jobs
  holeMinMm: tuned('Smallest meteorite hole', 1.0, 'mm', 'A hit in every run is dramatic licence. In reality the chance is about 9% per 1,000 m2 (from NASA NTRS 19720026179).'),
  holeMaxMm: tuned('Largest meteorite hole', 1.5, 'mm', 'A 5 mm hole would leave no time to react.'),
  stormMinLoss: tuned('Sunlight lost in a mild storm', 0.45, 'of sunlight', 'Tables for Mars dust give a loss of about 60% at an optical depth near 3 (Appelbaum and Flood 1989).'),
  stormMaxLoss: tuned('Sunlight lost in a severe storm', 0.65, 'of sunlight', 'The 2018 storm took 97%. Nobody could survive that here.'),
  coldMinK: tuned('Mild cold snap', 15, '°C colder', 'Estimate.'),
  coldMaxK: tuned('Severe cold snap', 28, '°C colder', 'Estimate.'),
  blightPerSol: tuned('Potatoes lost to blight', 0.02, 'per sol', 'Real late blight can take a field in weeks. Slower here, so that you can react.'),
  fireBase: tuned('Chance of fire at 21% oxygen', 0.00004, 'per sol', 'Estimate, about 2% per run at normal oxygen. No source gives a rate.'),
  fireScale: tuned('Oxygen rise that makes fire 2.7 times as likely', 0.95, '% points', 'Estimate, so that fire is likely above 27%. In NASA tests at 30% even fire-resistant cloth burned.'),
  reserveKg: tuned('Oxygen in one reserve bottle bank', 20, 'kg', 'Raises the dome by about 0.7 kPa. There are three.'),
} satisfies Record<string, Parameter>;

export type ParameterId = keyof typeof DEFINITIONS;

/** The same numbers by name, for the simulation. */
export const P = Object.fromEntries(Object.entries(DEFINITIONS).map(([id, p]) => [id, p.value])) as Record<ParameterId, number>;

/** For the interface: the full list with sources. */
export const PARAMETERS: readonly Parameter[] = Object.values(DEFINITIONS);
