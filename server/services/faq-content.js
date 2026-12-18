'use strict';

const LABOR_FAQS = [
    {
        q: 'Is EVOGOVCON free to join?',
        a: 'Yes. Registering your skills profile and using the vendor readiness checklist is completely free. EVOGOVCON is funded through prime contractor subscriptions, not worker fees.'
    },
    {
        q: 'What is SAM.gov and do I need it?',
        a: 'SAM.gov (System for Award Management) is the federal government\'s official vendor database. Any individual or company seeking to work on federal contracts — either directly or as a subcontractor — must be registered. Registration is free and takes about 10–15 minutes. Our checklist walks you through every step. If you already have a DUNS/UEI number, have it ready. Registration must be renewed annually.'
    },
    {
        q: 'What kinds of workers does EVOGOVCON serve?',
        a: 'EVOGOVCON serves skilled tradespeople, technical specialists, and service professionals across a wide range of fields — including fiber/broadband installation, CDL trucking, electrical, concrete and civil construction, IT and cloud infrastructure, welding, HVAC/plumbing, landscaping, and administrative roles. If your skill is relevant to government infrastructure or services, you belong here.'
    },
    {
        q: 'How do prime contractors find me?',
        a: 'Once you complete your profile, prime contractors subscribed to EVOGOVCON can search for workers by trade, certifications, location, and availability. When a prime is interested, they send a connection request through the platform. You can review the request, see the prime\'s company information, and accept or decline. Your contact information is only shared after you accept.'
    },
    {
        q: 'Do I need to form a business to use this platform?',
        a: 'No — you can register as an individual worker. However, many federal and state contracts require subcontractors to operate as a legal business entity (LLC, sole proprietorship, or corporation). Our checklist covers how to form a basic business entity if you choose to, and explains the difference between working as an employee of a sub versus running your own firm.'
    },
    {
        q: 'What certifications help me get more work?',
        a: 'For government contracting, the most valuable certifications are those tied to set-aside programs: SBA 8(a), HUBZone, Service-Disabled Veteran-Owned Small Business (SDVOSB), Women-Owned Small Business (WOSB), and state-level equivalents like Texas HUB or California DVBE. Trade-specific certifications (OSHA-10/30, BICSI, CompTIA, CDL Class A/B, AWS Welding, NABCEP solar) also significantly improve your visibility on the platform.'
    },
    {
        q: 'How does the Vendor Readiness Checklist work?',
        a: 'The checklist breaks federal, state and subcontracting readiness into action items you can tick off as you go. Your readiness score updates as you complete items, and you receive an email with next steps when you pass 25%, 50% and 100%.'
    },
    {
        q: 'Is my profile information kept private?',
        a: 'Your profile can be seen only by signed-in EVOGOVCON members, such as prime contractors and small businesses searching the directory. Your phone number and email are not shown until you accept a connection request. You can deactivate your profile at any time from your profile settings page.'
    },
    {
        q: 'Can I upload a resume or portfolio?',
        a: 'Yes. From the Resume page in your dashboard you can upload one PDF, up to 10 MB. Signed-in members who find you in the directory can view and download it. We recommend keeping your resume focused on relevant experience and listing certifications or licenses prominently on the first page.'
    },
    {
        q: 'What happens after I register?',
        a: 'After registering, your profile is immediately searchable by signed-in prime contractors and small businesses, and you start seeing automatic matches: open jobs that share a NAICS code with your trade. We recommend completing the Vendor Readiness Checklist next; it walks you through SAM registration, business entity setup, and certification pathways.'
    }
];

const BUSINESS_FAQS = [
    {
        q: 'How is a business different from a worker on EVOGOVCON?',
        a: 'Workers are individual tradespeople; businesses are companies (LLCs, S-corps, sole proprietors operating under a DBA, etc.) that hold contracts and hire labor. The business portal is designed for entities that want to compete for subcontracts as a company, generate a capability statement, and maintain a full company profile with NAICS codes and certifications.'
    },
    {
        q: 'What is a capability statement and why do I need one?',
        a: 'A capability statement is a one-page business summary that many prime contractors ask for before engaging a subcontractor. It includes your company overview, core competencies, differentiators, past performance, NAICS codes, and contact information. EVOGOVCON builds a one-page statement from your profile that you can print to PDF, and you can upload your own PDF statement for members to view. Your NAICS codes are also matched automatically to open opportunities, free.'
    },
    {
        q: 'What certifications matter most for small businesses seeking government subcontracts?',
        a: 'The most valuable certifications are SBA 8(a) Business Development, HUBZone, Women-Owned Small Business (WOSB/EDWOSB), Service-Disabled Veteran-Owned Small Business (SDVOSB), and for Texas contractors, the HUB (Historically Underutilized Business) certification. These designations allow prime contractors to use your firm on set-aside contract vehicles and satisfy their small business subcontracting plans.'
    },
    {
        q: 'Do I need a SAM.gov registration?',
        a: 'Yes, SAM.gov registration is required to receive payments from any federal contract, including subcontracts. Registration is free at sam.gov and must be renewed annually. You will also receive a UEI (Unique Entity Identifier) which is required on all federal contract documentation. Our checklist walks through the SAM registration process step by step.'
    },
    {
        q: 'How does the NAICS code system work?',
        a: 'NAICS (North American Industry Classification System) codes identify what industry your business operates in. Most government contracts are tagged with one or more NAICS codes, and prime contractors look for subcontractors with matching codes. On EVOGOVCON you choose your codes from our NAICS directory; we then match them automatically to open opportunities, at no cost, and prime contractors can search for businesses by NAICS code.'
    },
    {
        q: 'How do prime contractors contact my business?',
        a: 'Prime contractors on EVOGOVCON can search businesses by certifications, NAICS codes, state, and service radius. When they find your business, they send a connection request through the platform, which appears in your dashboard. Your contact details are only shared after you accept the connection.'
    }
];

const PRIME_FAQS = [
    {
        q: 'How does the prime contractor approval process work?',
        a: 'Prime contractor accounts are active as soon as you register, so you can search the directory and post opportunities right away. EVOGOVCON administrators may review new accounts and can suspend an account that does not appear to be a legitimate contractor. We do not independently verify SAM.gov registrations or certifications; confirm a subcontractor\'s status at SAM.gov and the certifying agency before you rely on it.'
    },
    {
        q: 'What are the subscription tiers and what do they include?',
        a: 'Every tier can post opportunities and RFQs and sees automatic NAICS matches for each posting: the businesses and labor members whose codes match. Basic (Free): 5 profile views and 5 connection requests per month. Pro ($49/month): unlimited profile views, 20 connection requests per month, one-click invitations to all matches for a posting, CSV export of searches and matches, email alerts when new members match your open postings, and insights for each posting. Enterprise ($99/month): everything in Pro plus unlimited connection requests, an outreach report of every invitation and connection request with CSV download, saved searches with a weekly email of new members, and team seats: the owner plus 4 teammates, each with their own sign-in. Paid features start once your subscription payment is active. Monthly limits reset on the 1st of each calendar month.'
    },
    {
        q: 'How does the RFQ (Request for Quote) system work?',
        a: 'Any prime contractor can post an RFQ or opportunity with its trade, location, timeline, NAICS codes and description. As soon as it is published, EVOGOVCON lists the active small businesses whose NAICS codes match, and you can invite them to apply. Members whose codes match also see your posting on their automatic matches page.'
    },
    {
        q: 'How do I search for workers and businesses?',
        a: 'Prime contractors can search the Labor Directory for individual workers or the Business Directory for subcontracting companies. You can filter by trade category, state, travel willingness, SAM.gov registration status, and certifications. Results are sorted by profile completeness. Connection requests are sent through the platform, and the worker or business must accept before any contact information is shared.'
    },
    {
        q: 'What should I do if my application is denied?',
        a: 'If an administrator suspends or denies your prime contractor account, you will be told why. You can ask for a review by emailing admin@evoconnect.evobrand.net with corrected information.'
    }
];

module.exports = { LABOR_FAQS, BUSINESS_FAQS, PRIME_FAQS };
