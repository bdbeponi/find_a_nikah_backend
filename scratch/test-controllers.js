import assert from "node:assert/strict";
import { parseCoords, calculateDistanceKm, calculateAge } from "../src/utils/geo.js";

console.log("Running controller utility & logic verification...");

// 1. Test parseCoords with various input formats
const arrCoords = [90.4125, 23.8103]; // [lng, lat]
const parsedArr = parseCoords(arrCoords);
assert.equal(parsedArr[0], 23.8103, "Latitude from array parsed");
assert.equal(parsedArr[1], 90.4125, "Longitude from array parsed");

const objCoords1 = { latitude: 23.8103, longitude: 90.4125 };
const parsedObj1 = parseCoords(objCoords1);
assert.equal(parsedObj1[0], 23.8103);
assert.equal(parsedObj1[1], 90.4125);

// Test query aliases: lati, log
const objCoords2 = { lati: "23.8103", log: "90.4125" };
const parsedObj2 = parseCoords(objCoords2);
assert.equal(parsedObj2[0], 23.8103);
assert.equal(parsedObj2[1], 90.4125);

// Test GeoJSON object format
const geoJson = { type: "Point", coordinates: [90.4125, 23.8103] };
const parsedGeo = parseCoords(geoJson);
assert.equal(parsedGeo[0], 23.8103);
assert.equal(parsedGeo[1], 90.4125);

// 2. Test calculateDistanceKm
// Distance between Dhaka (23.8103, 90.4125) and Chittagong (22.3569, 91.7832) is ~210 km
const dhakaCoords = { latitude: 23.8103, longitude: 90.4125 };
const ctgCoords = { latitude: 22.3569, longitude: 91.7832 };
const distKm = calculateDistanceKm(dhakaCoords, ctgCoords);
assert(distKm > 200 && distKm < 230, `Distance should be ~210-220km, got ${distKm}`);

// Distance between same points should be 0
assert.equal(calculateDistanceKm(dhakaCoords, dhakaCoords), 0);

// 3. Test calculateAge
const dob25 = new Date();
dob25.setFullYear(dob25.getFullYear() - 25);
assert.equal(calculateAge(dob25), 25);

console.log("✅ All controller helper tests passed!");
