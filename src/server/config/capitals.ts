/** Places shown in the world overview: spread over every continent and climate. */
const c = (name: string, country: string, countryCode: string, latitude: number, longitude: number, timezone: string) => ({ name, country, countryCode, latitude, longitude, timezone });

export const CAPITALS = [
  c("London", "United Kingdom", "GB", 51.51, -0.13, "Europe/London"),
  c("Paris", "France", "FR", 48.86, 2.35, "Europe/Paris"),
  c("Reykjavik", "Iceland", "IS", 64.15, -21.94, "Atlantic/Reykjavik"),
  c("Istanbul", "Türkiye", "TR", 41.01, 28.98, "Europe/Istanbul"),
  c("Cairo", "Egypt", "EG", 30.04, 31.24, "Africa/Cairo"),
  c("Lagos", "Nigeria", "NG", 6.52, 3.38, "Africa/Lagos"),
  c("Nairobi", "Kenya", "KE", -1.29, 36.82, "Africa/Nairobi"),
  c("Cape Town", "South Africa", "ZA", -33.92, 18.42, "Africa/Johannesburg"),
  c("Dubai", "United Arab Emirates", "AE", 25.2, 55.27, "Asia/Dubai"),
  c("New Delhi", "India", "IN", 28.61, 77.21, "Asia/Kolkata"),
  c("Mumbai", "India", "IN", 19.08, 72.88, "Asia/Kolkata"),
  c("Bangkok", "Thailand", "TH", 13.76, 100.5, "Asia/Bangkok"),
  c("Singapore", "Singapore", "SG", 1.35, 103.82, "Asia/Singapore"),
  c("Beijing", "China", "CN", 39.9, 116.41, "Asia/Shanghai"),
  c("Tokyo", "Japan", "JP", 35.68, 139.65, "Asia/Tokyo"),
  c("Sydney", "Australia", "AU", -33.87, 151.21, "Australia/Sydney"),
  c("Auckland", "New Zealand", "NZ", -36.85, 174.76, "Pacific/Auckland"),
  c("Honolulu", "United States", "US", 21.31, -157.86, "Pacific/Honolulu"),
  c("Los Angeles", "United States", "US", 34.05, -118.24, "America/Los_Angeles"),
  c("New York", "United States", "US", 40.71, -74.01, "America/New_York"),
  c("Mexico City", "Mexico", "MX", 19.43, -99.13, "America/Mexico_City"),
  c("Bogotá", "Colombia", "CO", 4.71, -74.07, "America/Bogota"),
  c("São Paulo", "Brazil", "BR", -23.55, -46.63, "America/Sao_Paulo"),
  c("Buenos Aires", "Argentina", "AR", -34.6, -58.38, "America/Argentina/Buenos_Aires"),
];
