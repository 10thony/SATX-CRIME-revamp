const CRIME_WEIGHTS: Record<string, number> = {
  MURDER: 10950,
  "CAPITAL MURDER": 10950,
  "MURDER 1ST DEGREE": 10950,
  "MURDER 2ND DEGREE": 7300,
  MANSLAUGHTER: 2920,
  "SEXUAL ASSAULT OF A CHILD": 5475,
  "AGGRAVATED SEXUAL ASSAULT": 4380,
  "SEXUAL ASSAULT": 2920,
  RAPE: 2920,
  KIDNAPPING: 4745,
  "AGGRAVATED ROBBERY": 3285,
  ROBBERY: 2190,
  "AGGRAVATED ASSAULT": 1460,
  ASSAULT: 365,
  "BURGLARY OF HABITATION": 1095,
  "BURGLARY OF BUILDING": 730,
  "BURGLARY OF VEHICLE": 365,
  "AUTO THEFT": 730,
  THEFT: 180,
  "THEFT FROM MOTOR VEHICLE": 180,
  FRAUD: 365,
  "DRUG/NARCOTIC VIOLATIONS": 365,
};

export function getCrimeWeight(crimeType: string): number {
  const upper = crimeType.toUpperCase().trim();
  if (CRIME_WEIGHTS[upper]) return CRIME_WEIGHTS[upper];
  const partial = Object.entries(CRIME_WEIGHTS).find(
    ([key]) => upper.includes(key) || key.includes(upper),
  );
  if (partial) return partial[1];
  if (upper.includes("MURDER") || upper.includes("HOMICIDE")) return 7300;
  if (upper.includes("SEXUAL") || upper.includes("RAPE")) return 2920;
  if (upper.includes("ASSAULT")) return 365;
  if (upper.includes("ROBBERY")) return 2190;
  if (upper.includes("BURGLARY")) return 730;
  if (upper.includes("THEFT") || upper.includes("LARCENY")) return 180;
  if (upper.includes("FRAUD") || upper.includes("EMBEZZLEMENT")) return 365;
  return 90;
}

export function getWeightedSeverity(crimeType: string, crimeAgainst?: string): number {
  const base = getCrimeWeight(crimeType);
  const multiplier = crimeAgainst?.toUpperCase() === "PERSON" ? 1.25 : 1;
  return Math.floor(base * multiplier);
}
