import mongoose from "mongoose";
import dotenv from "dotenv";
dotenv.config();

const candidates = [
  {
    name: "Ayesha Siddiqua",
    email: "ayesha.test@gmail.com",
    gender: "female",
    dob: new Date("2000-05-15"),
    heightCm: 165,
    professionTitle: "Software Engineer",
    educationLevel: "bachelors",
    city: "Dhaka",
    country: "Bangladesh",
    lat: 23.8103,
    lng: 90.4125,
    aboutMe: "Software Engineer who loves coffee, books, traveling, and museums.",
    ethnicity: ["Bengali"],
    faith: ["sunni"],
    intentions: { getToknowDuration: "1_2_years", marriageTimeline: "within_1_year", involveFamily: "early" },
    aboutYou: { bornMuslim: true, haveChildren: false, relocateAbroad: true },
    traits: ["Thoughtful", "Creative", "Organized"],
    grewUpIn: ["Dhaka"],
    nationality: ["Bangladeshi"],
    languages: ["Bengali", "English"],
    practices: ["prays_5_times", "fasts_ramadan", "halal_strict"],
    images: ["/public/upload/sample_ayesha1.jpg", "/public/upload/sample_ayesha2.jpg"],
  },
  {
    name: "Fatima Zohra",
    email: "fatima.test@gmail.com",
    gender: "female",
    dob: new Date("2002-09-20"),
    heightCm: 160,
    professionTitle: "Doctor",
    educationLevel: "masters",
    city: "Dhaka",
    country: "Bangladesh",
    lat: 23.75,
    lng: 90.38,
    aboutMe: "Medical doctor, passionate about helping others, cooking, and art.",
    ethnicity: ["Bengali"],
    faith: ["sunni"],
    intentions: { getToknowDuration: "less_than_1_year", marriageTimeline: "asap", involveFamily: "immediately" },
    aboutYou: { bornMuslim: true, haveChildren: false, relocateAbroad: false },
    traits: ["Caring", "Warm", "Patient"],
    grewUpIn: ["Chittagong", "Dhaka"],
    nationality: ["Bangladeshi"],
    languages: ["Bengali", "English", "Arabic"],
    practices: ["prays_5_times", "fasts_ramadan", "reads_quran_daily"],
    images: ["/public/upload/sample_fatima.jpg"],
  },
  {
    name: "Maryam Khan",
    email: "maryam.test@gmail.com",
    gender: "female",
    dob: new Date("1998-03-10"),
    heightCm: 168,
    professionTitle: "Architect",
    educationLevel: "bachelors",
    city: "Sylhet",
    country: "Bangladesh",
    lat: 24.8949,
    lng: 91.8687,
    aboutMe: "Architect designing modern sustainable spaces. Love nature and interior design.",
    ethnicity: ["Bengali"],
    faith: ["sunni"],
    intentions: { getToknowDuration: "1_2_years", marriageTimeline: "within_2_years", involveFamily: "early" },
    aboutYou: { bornMuslim: true, haveChildren: false, relocateAbroad: true },
    traits: ["Ambitious", "Friendly", "Calm"],
    grewUpIn: ["Sylhet"],
    nationality: ["Bangladeshi"],
    languages: ["Bengali", "English"],
    practices: ["prays_5_times", "fasts_ramadan"],
    images: ["/public/upload/sample_maryam.jpg"],
  },
  {
    name: "Zaynab Rahman",
    email: "zaynab.test@gmail.com",
    gender: "female",
    dob: new Date("2001-11-25"),
    heightCm: 158,
    professionTitle: "Graphic Designer",
    educationLevel: "bachelors",
    city: "Chittagong",
    country: "Bangladesh",
    lat: 22.3569,
    lng: 91.7832,
    aboutMe: "UI/UX Designer. Coffee enthusiast, love photography, calligraphy and good books.",
    ethnicity: ["Bengali"],
    faith: ["sunni"],
    intentions: { getToknowDuration: "1_2_years", marriageTimeline: "within_1_year", involveFamily: "early" },
    aboutYou: { bornMuslim: true, haveChildren: false, relocateAbroad: false },
    traits: ["Creative", "Honest", "Optimistic"],
    grewUpIn: ["Chittagong"],
    nationality: ["Bangladeshi"],
    languages: ["Bengali", "English"],
    practices: ["prays_5_times", "fasts_ramadan", "hijab"],
    images: ["/public/upload/sample_zaynab.jpg"],
  },
];

async function run() {
  await mongoose.connect(process.env.MONGODB_URL, { dbName: "test" });

  for (const c of candidates) {
    let u = await mongoose.connection.collection("users").findOne({ email: c.email });
    if (!u) {
      const res = await mongoose.connection.collection("users").insertOne({
        fullName: c.name,
        email: c.email,
        gender: c.gender,
        role: "member",
        accountStatus: "active",
        isVerified: true,
        lastActiveAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      u = { _id: res.insertedId };
    }

    await mongoose.connection.collection("profiles").updateOne(
      { userId: u._id },
      {
        $set: {
          userId: u._id,
          gender: c.gender,
          religion: "islam",
          faith: c.faith,
          ethnicity: c.ethnicity,
          dateOfBirth: c.dob,
          heightCm: c.heightCm,
          educationLevel: c.educationLevel,
          professionTitle: c.professionTitle,
          maritalStatus: "never_married",
          city: c.city,
          country: c.country,
          location: {
            type: "Point",
            coordinates: { longitude: c.lng, latitude: c.lat, distance: 25 },
          },
          aboutMe: c.aboutMe,
          marriageIntentions: c.intentions,
          aboutYou: c.aboutYou,
          personalityTraits: c.traits,
          grewUpIn: c.grewUpIn,
          nationality: c.nationality,
          languages: c.languages,
          religiousPractices: c.practices,
          faceVerification: { isFaceVerified: true, verifiedAt: new Date() },
          images: c.images,
          profileStatus: "published",
          isDiscoverable: true,
          completeness: 95,
          publishedAt: new Date(),
        },
      },
      { upsert: true }
    );
  }

  console.log(`✅ Seeded ${candidates.length} female candidate profiles for deck testing`);
  await mongoose.disconnect();
}

run();
