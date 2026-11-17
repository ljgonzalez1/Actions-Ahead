import type { Scenario } from './scenarios.ts';

/**
 * The example requests in English (UK) for examples/en: the same requests as the Spanish ones, by
 * example (its English name), written as a person would write them in English.
 */
export const SCENARIOS_EN: Record<string, Scenario> = {
  'demo-juan-pablo': `I'm Juan Pablo, I'm 34 and I live in Santiago. I want to organise everything I have on between November 2026 and May 2027 (I start on Wednesday 4 November). I work Monday to Friday; the public holidays of the period that matter to me are 8 and 25 December, 1 January and 2 and 3 April. For me the year is a success if I close the start-up's round (or we decide to wait), get married, give the talk in Austin and run the marathon.

Health: a check-up with blood tests on Tuesday 10 November at 8:00 (12-hour fast; laboratory +56 2 2987 6543). The results come back in 2 business days. If they are normal, that's it; if my blood sugar is high, I see an endocrinologist within 15 days and then have 6 nutrition check-ups every 2 weeks; if the sample was bad, I repeat the test.

Teeth: assessment with the dentist on 17 November at 18:30. Then I choose an implant (more expensive, lasts for decades; I can only choose it until 31 January) or a bridge (faster). The implant needs surgery before 28 February (the clinic sets the date), 3 months of osseointegration and then the crown, not before 4 months after the surgery.

Santiago Marathon, on 11 April at 7:00: registration between 1 December and 28 February; 12 long runs on Sundays from 8 November; a trial half marathon on 24 January (after the eighth long run). If I run it under 1:50 I aim for 3:50; if not, I adjust the plan. I can't run between the implant surgery and the end of the osseointegration.

Data science diploma: enrolment until 13 November; 5 modules every 2 weeks from 16 November at 19:00; final project after the fourth module, ideally on 29 January and 5 February at the latest. The mark arrives 10 to 20 business days later; if I fail, I sit the resit (another project).

Start-up: pitch deck by 20 November, rehearsal with my mentor on the 23rd at 17:00, meetings with Andes Ventures (26 November, 10:00) and Pacífico Capital (2 December, 15:30). Then we choose: Andes (their offer is valid for 3 weeks from the meeting), Pacífico (lower valuation, more mentoring) or neither (we carry on with our own money and redo the pitch). With a fund: due diligence ideally by 8 January and by the 15th at the latest, signing with the lawyers within 14 days (note down the closing date) and the round closed before the end of the fiscal quarter, on 15 February. Only then can we hire two engineers (it is blocked for now). There is a monthly board meeting from 30 November (5 meetings). The kick-off is on 9 November and the team is on holiday from 4 to 15 January.

Visa for the talk at SXSW (Austin): DS-160 form and paying the fee; book the interview at least 30 days ahead; the interview is on 13 January at 8:15 (arrive 45 minutes early). If it is approved, the passport comes back in 5 business days; if it goes into administrative processing, I wait and ask again; if it is refused, I cancel the talk.

Travel: book a cabin in Chiloé before 30 November for the weekend of 18 to 21 December. Austin: flights (with the visa in the passport) ideally before 10 February, hotel, flying out on 12 March at 7:30, the talk on the 15th at 14:00, back on the 19th at 18:00 and the expense report within 5 business days.

Paperwork: the car's roadworthiness test before 30 November; the compulsory insurance (SOAP, lasts a year) and the vehicle tax between 1 February and 31 March (it needs the test up to date and the SOAP). I've already done the change of address (28 October). Registering as self-employed with the SII is blocked until the tax PIN arrives by post.

Proposal and marriage: buy the ring before 10 December (jeweller: jeweller@example.com) and talk to the in-laws. The proposal is in Chiloé on 19 December at 20:00 (the ring goes in the hand luggage). If she says yes, we announce the engagement; if she needs time, I give her space and we talk again. Then we decide on a small civil ceremony or a civil ceremony with a party (the events centre can only be booked until the end of January) and who the witnesses will be. The civil wedding is on 24 April at 12:00, followed by the honeymoon in Cusco from 26 April to 3 May.

Family: my dad's 70th on 9 January at 13:00. Guest list by 27 November, get catering quotes and decide whether it is at home or in a restaurant (the venues get fully booked: until 15 December). Also a surprise video with greetings.

Bathroom: check for damp, ask for 3 quotes (one every 2 business days, within the next 10 days), choose between Pedro the builder and RenovaYa, pay the deposit and do the works 1 to 3 weeks later. If dad's party is at home, the works wait until it is over.

Finances: I've already checked my savings and I'm paying for the ring from savings (otherwise it would be with a personal loan). Tax return between 1 and 30 April.

Context dates: Christmas Eve with the family, New Year at the beach and a review of the plan after six months.

Free time and other things: I'm the game master of a role-playing campaign (6 sessions every 2 weeks from 7 November at 16:00); a FIFA tournament with registration until 20 November, group stage on 28, 29 and 30 November and play-offs on 12 December if I qualify (if not, a rematch with the group). Volunteering: 4 building days on Saturdays from 7 November. My dog Tango's vaccinations are up to date (they last a year), monthly grooming from 21 November (3 times), and I need to book him into dog boarding for the Austin trip, ideally 10 days before and 3 days before at the latest.

I want tabs to keep things in order: Health (check-up, teeth and marathon), Study and work (diploma, start-up, finances and volunteering), Family and partner (proposal and marriage, honeymoon, dad's 70th, bathroom and finances) and Travel and paperwork (visa, travel, paperwork and honeymoon). The priorities are the check-up, the diploma, the start-up, the finances, the visa and the proposal; the marathon, the travel and the bathroom are secondary, and the volunteering is optional.`,

  'moving-house': `My family (my partner, our two children and I) is moving from Santiago to Valdivia. The move is on Saturday 27 March 2027 from 8:00 and the lorry takes all day. I start getting organised on Monday 4 January.

Home: we need to look for a flat to rent in Valdivia and view flats at the weekends in January. When we find one, we apply; the letting agent usually answers within one or two weeks. If we haven't got a flat before 15 February, we go to an Airbnb for a month while we keep looking.

School: choose a school for the children (ideally before 10 January) and enrol them; enrolment closes on 15 January and to enrol them we need their school reports and transfer certificates. After that, buy uniforms and school supplies before March.

Work: I'm staying at the same company, but working remotely. I have to give a month's notice before the move and sign an addendum to my contract.

Current flat: the tenancy ends on 31 March and we have to tell the landlord 60 days in advance that we are not renewing. We hand it over after the move, before 31 March, and the deposit is returned between a week and a month later.

The move: we already have quotes from two companies and one is missing. We have to book three weeks in advance, sell or give away the furniture that doesn't fit (a week before at the latest) and pack during the last week.

On arrival: transfer the electricity, water and internet (it can be requested from two weeks before and should be ready on moving day) and do the change of address within the first month.

Organise it in three tabs: Home (new home, current flat and the move), Family (school and work) and Paperwork (current flat and paperwork on arrival). The priorities are the new home, the school and the move; the paperwork on arrival is secondary.`,

  'app-launch': `We're a small team and we're launching our recipe app on iOS and Android on Tuesday 1 June 2027 at 10:00. We start on Monday 1 February.

Development: there are four two-week sprints left, one after the other, from 1 February at 9:00. When the third one finishes we run a two-week closed beta with 50 people, who have to be recruited before that sprint ends. If the beta comes back with many bugs, we add an extra bug-fixing sprint (two weeks) before calling the version finished.

Legal: write the terms and conditions and the privacy policy before 1 April. Our lawyer reviews them in a few days (a week at most) and then they are published on the landing page.

Marketing: the landing page ideally by 15 April and a 30-second video by 15 May. The social media campaign runs during the week before the launch.

Stores: submit the app for review when the final version and the legal texts are ready, ideally on 10 May and before 20 May at the latest. Apple takes between one and seven days; Google, between one and three. If Apple rejects it, we fix it and send it again. We launch when it is approved in both stores.

A week after the launch we review the metrics.

I want two tabs: Product (development, testing, stores and launch) and Business (legal, marketing, stores and launch). Development, testing, stores and launch are priorities; legal and marketing, normal.`,

  'masters-application': `I want to study for a master's degree in the United Kingdom starting in September 2027, with a grant. I start getting organised on Monday 11 January 2027 and the flight would be on Sunday 12 September at 21:00.

English: I need 7.0 in the IELTS. I have to register before the end of January; there are test dates on 20 February and 20 March (I don't know yet which one I'll get). The results arrive 13 days after the test. If my score isn't high enough, I sit it again.

Documents: degree certificate and academic transcript, which have to be officially translated (order the translation before 1 March; it takes 10 business days). For the grant I also need a criminal record certificate, which is valid for 30 days, so it's best to request it from mid-April.

Letters: two reference letters, from my former manager and from my supervisor. I want to ask for them before 1 February; they usually take between one and three weeks.

Universities: I'm applying to three. Applications close on 31 March (A), 15 April (B) and 30 April (C), and to apply I need the translations and the letters. Each one answers between 2 and 8 weeks later. With the first answer I can already decide which offer to accept; if none accepts me, I prepare next year's application. A conditional offer also counts for the grant.

Grant: applications close on 15 May and ask for the acceptance letter, the documents and certified English. The results come out between July and August. If I get it, I sign the agreement; if not, I apply for a student loan.

Travel: with the funding secured I apply for the student visa (it takes 2 to 4 weeks), buy the tickets and travel. The plan is complete when I take that flight.

Use tabs: Application (English, documents, letters and universities), Money (funding and travel) and Travel. English, documents, universities and funding are priorities; the travel is secondary.`,

  'kitchen-renovation': `We're going to renovate the kitchen of our flat to open it up to the living room, with made-to-measure units. We start on Monday 1 February 2027 and it has to be ready before May: on Saturday 1 May my family arrives for a visit and I want to give them a welcome dinner at 20:00 (if the works have started and haven't finished, there's no dinner at home).

Design: we take measurements and photos, and commission the plan from an architect (architect@studio.example), who takes between one and three weeks to send the proposal. Then we decide whether we go for an island or a peninsula; if it's an island, the drain has to be moved, so first we get a quote for moving it and then the design is approved.

Permission: with the design approved we ask the building management for permission (management@building.example). If they don't answer within 10 business days, it counts as approved.

Purchases (with the design approved): the made-to-measure units take six weeks to be made from when they are ordered. We also have to buy the oven and the hob (ideally before the end of March) and the floor tiles, which have to be there before the works start (the shop is at Av. de las Industrias 1234, Santiago).

Works: they start with knocking down the wall, on a date we agree with the builder once we have the permission. When the wall comes down we'll find out whether there are pipes or cables inside it. The plumbing and wiring are done 2 to 6 days after the start; then the floor and, with everything bought, the units and the worktop, ideally before 30 April.

While the works last we cook in a temporary kitchen in the living room, which has to be set up before they start.

Group it in tabs: Works (design, permission and works), Purchases and Life at home. The permission and the works are priorities; life during the works is optional.`,

  'organising-a-conference': `I'm organising Open Data Day 2027: a one-day conference on Friday 15 October 2027 from 8:00 (about 10 hours) for 250 people. I start on Monday 1 March. Business days are Monday to Friday and the public holidays of the period are 21 May, 15 August and 18 and 19 September. Everything ends with the report to the sponsors and the videos published.

Venue: get quotes from events centres during March and ask for the university auditorium, which is free but only confirms in June (extension@university.example, +56 2 2345 6789). With the quotes and the university's answer we choose: if it's the university, we sign an agreement; if it's the events centre, they hold the date until 15 July and the booking has to be paid by 31 July at the latest.

Programme: the call for talks is open throughout April. The selection committee has to be set up before 15 April, the proposals assessed during May and the selected speakers notified before 15 June at the latest. We don't know whether the international keynote will come: it depends on a sponsor covering the flights. The schedule is published ideally on 1 August, with the venue confirmed.

Sponsorship (I'd like to see it in amber): prepare a pack and send it to ten companies before the end of April (better if the website is already published). They answer between 2 and 6 weeks later. We sign the agreements and receive the logos for the badges ideally before 15 September.

Promotion: the website (https://conference.example.org) by the end of March. Registration opens from 1 July, with the venue confirmed, and from Monday 5 July at 10:00 we make six social media posts, one every two weeks. If it gets fully booked, we open a waiting list; if not, we run an extra campaign with the sponsors. Registration closes on 8 October. Watch out for the winter holidays (12 to 23 July) and for a similar conference in another city on 22 September.

Logistics: with the venue confirmed, hire the catering (before 15 September) and the sound and streaming (before 30 September at the latest). The badges are printed on 13 October, with registration closed and the logos in. The team arrives at 7:00 on the day of the event to meet the sound crew.

Wrap-up: send the satisfaction survey two business days later, publish the videos within three weeks and report back to the sponsors before 30 November.

Split it into tabs: Content (programme and promotion), Operations (venue, logistics and wrap-up) and Finance (sponsorship and wrap-up). The venue and the programme are priorities; the wrap-up is optional.`,

  // Examples of the format (one feature each)
  'room-blocking': `I coordinate the rehearsal season in the community hall from Monday 2 November 2026. On Monday 9 November, from 9:00 to 18:00, there is electrical maintenance in the hall: while it lasts, neither the theatre group nor the choir can rehearse. The theatre group first hands out the script and then holds the dress rehearsal in the hall. The choir also rehearses in the hall, but the two groups can never use it at the same time. The season opens when both groups have rehearsed. The hall is the priority; the choir rehearsal is low priority.`,

  'walking-goal': `From Monday 2 November 2026 I want to take up walking again: 30 minutes every day at 7:00 until 27 December, and five of the seven days of each week are enough for me. On Thursday 5 November I walk at 19:30 instead of 7:00. I've already walked on 2 and 3 November. I also want to get my driving licence: finish the driving lessons and take the practical test; if I fail it, I take it again, three times at most. The licence is collected five business days after passing the test (8 December is a public holiday). Walking is the most important thing.`,

  'saving-for-tuition': `I want to save the money for the course and enrol; I start on Monday 2 November 2026. I need a $600,000 deposit (Chilean pesos): I have $450,000 in the account, but $50,000 is set aside for the rent, and I applied for a $200,000 grant that hasn't been confirmed yet. With half of the deposit I can already book a place, and then I pay the $350,000 enrolment fee (it counts when the payment is confirmed). Also, for the course's reading club I have to read 12 books: I read 4 in October and 2 in November, and half of them is enough to join the club.`,

  'trip-routes': `We want to tour the south during the holidays; we start getting organised on 2 November 2026. We can combine several ways of travelling: bus, train, hire car or plane. We've already chosen the bus and the train, we've ruled out the plane, and we haven't decided yet whether we also hire a car. For each way of travelling we have to buy the tickets (or hire the car), and transport is sorted with any of them.`,

  'moving-boxes': `We have to pack up the house for the move, from 2 November 2026. First we buy boxes and tape. Then we pack the kitchen (the crockery and the pans) and the bedrooms (the bedding and, in the children's room, the toys). Organise it by boxes: the whole house, the kitchen, the bedrooms and, inside the bedrooms, the children's room. The house is packed when all of that is done.`,

  'delivery-in-parts': `I'm organising the neighbourhood fair from 2 November 2026. We have to apply for the council permit; with the permit, we allocate the stalls and then let the neighbours know. We also have to get the awnings, which need the permit. The fair starts when the neighbours have been told and we have the awnings. Give me the plan in two small parts, even if it fits in a single file.`,

  'update-without-deleting': {
    mode: 'update',
    request: `Change «File the receipts» to «File the receipts by year». Add a step «Scan the important receipts» after gathering them. Delete «Go through the old papers», which is no longer needed. Don't touch anything else.`,
  },
  'feature-tour': {
    mode: 'update',
    request: `Rename «Hand in the form» to «Hand in the form at the office», and after it add a step «Keep a copy of the receipt». I no longer need the tab «Spare tab», the box «Spare box», the line «Spare line» or the step «Print the poster»: delete them. Don't touch anything else.`,
  },
};
