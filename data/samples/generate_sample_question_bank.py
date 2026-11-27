#!/usr/bin/env python3
"""Regenerates every sample data file from one source of truth (spec 23.1).

Outputs (paths relative to the repository root):
  data/samples/question_bank_template.xlsx            empty two-sheet template with drop-downs + Instructions
  data/samples/sample_question_bank_indian_history.xlsx  100 MCQs + 20 descriptive, difficulties 1-5, 7 untagged rows
  data/samples/sample_import_duplicates_test.xlsx     13 rows with an "Expected Result" column
  db/seeds/test_questions_seed.sql                    loads the sample rows into the two test tables
  apps/api/internal/service/testdata_seed.json        same rows, embedded in the API for "Reset test data"
  apps/api/internal/httpapi/testdata/*.json           fixtures for the Go import tests
  apps/web/public/templates/question_bank_template.xlsx  template served by the import screen (IMP-09)

Usage:  python data/samples/generate_sample_question_bank.py      (requires openpyxl)
"""
import json
import os
import random
import uuid
from datetime import datetime, timezone

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SOURCE = "Sample dataset v2"

MCQ_HEADERS = ["Sl No", "Questions", "Option 1", "Option 2", "Option 3", "Option 4", "Correct Answer",
               "Difficulty Level (1-5)", "Marks", "Notes/Comment"]
MCQ_EXTRA = ["Option 5", "Option 6", "Subject", "Topic", "Tags", "Explanation", "Source"]
DESC_HEADERS = ["Sl No", "Questions", "Answers", "Difficulty Level (1-5)", "Marks", "Notes/Comment"]
DESC_EXTRA = ["Subject", "Topic", "Tags", "Source"]

DARK = PatternFill("solid", fgColor="0F4C5C")
LIGHT = PatternFill("solid", fgColor="5FA8B5")
WHITE = Font(color="FFFFFF", bold=True)

# (question, [correct option first, then distractors], number of correct options, difficulty, topic, tags, explanation)
# Options are shuffled with a fixed seed so correct answers are spread across positions.
MCQ = [
    ("Which river valley was home to the Harappan civilisation?", ["Indus", "Ganga", "Godavari", "Kaveri"], 1, 1, "Ancient India", "harappa", ""),
    ("Mohenjo-daro is located in present-day which country?", ["Pakistan", "India", "Afghanistan", "Bangladesh"], 1, 1, "Ancient India", "harappa", ""),
    ("Who founded the Maurya Empire?", ["Chandragupta Maurya", "Ashoka", "Bindusara", "Bimbisara"], 1, 1, "Ancient India", "maurya", ""),
    ("Who was the teacher and adviser of Chandragupta Maurya?", ["Chanakya", "Panini", "Kalidasa", "Aryabhata"], 1, 1, "Ancient India", "maurya", ""),
    ("Which war led Ashoka to embrace Buddhism?", ["Kalinga War", "First Battle of Panipat", "Battle of the Hydaspes", "Battle of Tarain"], 1, 2, "Ancient India", "maurya; ashoka", "Ashoka's thirteenth rock edict describes his remorse after Kalinga."),
    ("The Arthashastra is traditionally attributed to whom?", ["Kautilya", "Megasthenes", "Banabhatta", "Vishakhadatta"], 1, 2, "Ancient India", "maurya", ""),
    ("Indica, an account of Mauryan India, was written by whom?", ["Megasthenes", "Fa-Hien", "Hiuen Tsang", "Al-Biruni"], 1, 3, "Ancient India", "maurya; travellers", "Megasthenes was the Seleucid envoy to Chandragupta's court."),
    ("Which Gupta ruler is called the 'Napoleon of India' by historian V. A. Smith?", ["Samudragupta", "Chandragupta II", "Harsha", "Ashoka"], 1, 3, "Ancient India", "gupta", ""),
    ("Which Gupta ruler took the title Vikramaditya?", ["Chandragupta II", "Samudragupta", "Skandagupta", "Kumaragupta I"], 1, 3, "Ancient India", "gupta", ""),
    ("Aryabhata, author of the Aryabhatiya, lived during which period?", ["Gupta period", "Mauryan period", "Mughal period", "Chola period"], 1, 2, "Ancient India", "gupta; science", ""),
    ("The ancient university of Nalanda was in which present-day state?", ["Bihar", "Uttar Pradesh", "Odisha", "West Bengal"], 1, 2, "Ancient India", "education", ""),
    ("Which Chinese pilgrim visited India during the reign of Harsha?", ["Hiuen Tsang (Xuanzang)", "Fa-Hien", "I-Tsing", "Marco Polo"], 1, 3, "Ancient India", "harsha; travellers", ""),
    ("The Great Stupa at Sanchi is in which state?", ["Madhya Pradesh", "Bihar", "Uttar Pradesh", "Maharashtra"], 1, 2, "Ancient India", "buddhism; architecture", ""),
    ("Which dynasty built the Brihadeeswarar Temple at Thanjavur?", ["Chola", "Pallava", "Pandya", "Chera"], 1, 2, "South India", "chola; architecture", "It was built by Rajaraja Chola I and completed around 1010 CE."),
    ("The Shore Temple at Mamallapuram was built by which dynasty?", ["Pallava", "Chola", "Chalukya", "Rashtrakuta"], 1, 3, "South India", "pallava; architecture", ""),
    ("The Kailasa Temple at Ellora was built under which dynasty?", ["Rashtrakuta", "Chalukya", "Hoysala", "Kadamba"], 1, 4, "South India", "architecture", ""),
    ("Which northern king was defeated by the Chalukya ruler Pulakeshin II?", ["Harsha", "Samudragupta", "Ashoka", "Kanishka"], 1, 4, "South India", "chalukya", ""),
    ("The Fourth Buddhist Council is associated with which Kushan king?", ["Kanishka", "Ashoka", "Menander", "Rudradaman"], 1, 4, "Ancient India", "buddhism; kushan", ""),
    ("In which language were most of Ashoka's edicts written?", ["Prakrit", "Persian", "Tamil", "Latin"], 1, 3, "Ancient India", "ashoka", ""),
    ("Which two scripts were used in Ashoka's inscriptions in the Indian subcontinent?", ["Brahmi", "Kharosthi", "Devanagari", "Gurmukhi"], 2, 4, "Ancient India", "ashoka; scripts", "Brahmi was used widely and Kharosthi in the north-west."),
    ("Where did Gautama Buddha attain enlightenment?", ["Bodh Gaya", "Sarnath", "Kushinagar", "Lumbini"], 1, 1, "Ancient India", "buddhism", ""),
    ("Where did the Buddha deliver his first sermon?", ["Sarnath", "Bodh Gaya", "Rajgir", "Vaishali"], 1, 2, "Ancient India", "buddhism", ""),
    ("Mahavira was which Tirthankara of Jainism?", ["24th", "1st", "12th", "23rd"], 1, 2, "Ancient India", "jainism", ""),
    ("Which is the oldest of the four Vedas?", ["Rigveda", "Samaveda", "Yajurveda", "Atharvaveda"], 1, 1, "Ancient India", "vedic", ""),
    ("Who won the First Battle of Tarain in 1191?", ["Prithviraj Chauhan", "Muhammad Ghori", "Jaichand", "Qutb-ud-din Aibak"], 1, 3, "Medieval India", "delhi sultanate", ""),
    ("Who founded the Mamluk (Slave) dynasty of Delhi?", ["Qutb-ud-din Aibak", "Iltutmish", "Balban", "Alauddin Khalji"], 1, 2, "Medieval India", "delhi sultanate", ""),
    ("Construction of the Qutub Minar was begun by whom?", ["Qutb-ud-din Aibak", "Iltutmish", "Alauddin Khalji", "Firoz Shah Tughlaq"], 1, 2, "Medieval India", "delhi sultanate; architecture", "Iltutmish completed the upper storeys."),
    ("Who was the first woman ruler of the Delhi Sultanate?", ["Razia Sultana", "Nur Jahan", "Chand Bibi", "Rani Durgavati"], 1, 1, "Medieval India", "delhi sultanate", ""),
    ("Price-control and market reforms in the Delhi Sultanate are associated with whom?", ["Alauddin Khalji", "Balban", "Muhammad bin Tughlaq", "Sikandar Lodi"], 1, 3, "Medieval India", "delhi sultanate", ""),
    ("Which Sultan shifted the capital from Delhi to Daulatabad?", ["Muhammad bin Tughlaq", "Firoz Shah Tughlaq", "Alauddin Khalji", "Ibrahim Lodi"], 1, 2, "Medieval India", "delhi sultanate", ""),
    ("Babur defeated whom in the First Battle of Panipat (1526)?", ["Ibrahim Lodi", "Rana Sanga", "Hemu", "Sher Shah Suri"], 1, 1, "Medieval India", "mughal", ""),
    ("Which Mughal emperor introduced the Din-i-Ilahi?", ["Akbar", "Jahangir", "Shah Jahan", "Aurangzeb"], 1, 2, "Medieval India", "mughal", ""),
    ("Who built the Taj Mahal?", ["Shah Jahan", "Akbar", "Jahangir", "Humayun"], 1, 1, "Medieval India", "mughal; architecture", ""),
    ("Who defeated Humayun and founded the Sur Empire?", ["Sher Shah Suri", "Hemu", "Babur", "Islam Shah Suri"], 1, 2, "Medieval India", "mughal; sur", ""),
    ("Which ruler rebuilt and extended the road later known as the Grand Trunk Road?", ["Sher Shah Suri", "Akbar", "Aurangzeb", "Balban"], 1, 3, "Medieval India", "sur", ""),
    ("Akbar's forces fought whom in the Second Battle of Panipat (1556)?", ["Hemu", "Ibrahim Lodi", "Ahmad Shah Abdali", "Maharana Pratap"], 1, 3, "Medieval India", "mughal", ""),
    ("The Battle of Haldighati (1576) was fought between Akbar's army and whom?", ["Maharana Pratap", "Rana Sanga", "Shivaji", "Rani Durgavati"], 1, 2, "Medieval India", "mughal; rajput", ""),
    ("The Tuzuk-i-Jahangiri is the memoir of which emperor?", ["Jahangir", "Babur", "Akbar", "Shah Jahan"], 1, 3, "Medieval India", "mughal; sources", ""),
    ("By what name are Babur's memoirs known?", ["Baburnama", "Akbarnama", "Ain-i-Akbari", "Humayunnama"], 1, 3, "Medieval India", "mughal; sources", ""),
    ("Who wrote the Akbarnama?", ["Abul Fazl", "Faizi", "Badauni", "Birbal"], 1, 3, "Medieval India", "mughal; sources", ""),
    ("Which two monuments were built during Shah Jahan's reign?", ["Taj Mahal", "Red Fort, Delhi", "Buland Darwaza", "Humayun's Tomb"], 2, 3, "Medieval India", "mughal; architecture", "Buland Darwaza and Humayun's Tomb belong to Akbar's reign."),
    ("Where is Aurangzeb's tomb?", ["Khuldabad", "Agra", "Delhi", "Lahore"], 1, 5, "Medieval India", "mughal", ""),
    ("Who founded the Vijayanagara Empire in 1336?", ["Harihara I and Bukka Raya I", "Krishnadevaraya", "Rama Raya", "Deva Raya II"], 1, 2, "South India", "vijayanagara", ""),
    ("Hampi was the capital of which empire?", ["Vijayanagara", "Bahmani", "Hoysala", "Kakatiya"], 1, 1, "South India", "vijayanagara", ""),
    ("Krishnadevaraya belonged to which dynasty of Vijayanagara?", ["Tuluva", "Sangama", "Saluva", "Aravidu"], 1, 4, "South India", "vijayanagara", ""),
    ("The Battle of Talikota (1565) led to the decline of which empire?", ["Vijayanagara Empire", "Bahmani Sultanate", "Mughal Empire", "Maratha Empire"], 1, 3, "South India", "vijayanagara", ""),
    ("Which Telugu work was written by Krishnadevaraya?", ["Amuktamalyada", "Manucharitra", "Kavirajamarga", "Gita Govinda"], 1, 5, "South India", "vijayanagara; literature", ""),
    ("The Gol Gumbaz is in which city?", ["Vijayapura (Bijapur)", "Hyderabad", "Golconda", "Bidar"], 1, 3, "South India", "deccan; architecture", ""),
    ("The Hoysala temples of Belur and Halebidu are in which state?", ["Karnataka", "Tamil Nadu", "Andhra Pradesh", "Kerala"], 1, 1, "South India", "hoysala; architecture", ""),
    ("Where was Shivaji Maharaj crowned Chhatrapati in 1674?", ["Raigad", "Pratapgad", "Sinhagad", "Purandar"], 1, 1, "Maratha Empire", "shivaji; coronation", "The coronation was performed by Gaga Bhatt."),
    ("At which fort was Shivaji Maharaj born?", ["Shivneri", "Raigad", "Torna", "Rajgad"], 1, 2, "Maratha Empire", "shivaji", ""),
    ("The Treaty of Purandar (1665) was signed between Shivaji and whom?", ["Mirza Raja Jai Singh I", "Shaista Khan", "Afzal Khan", "Aurangzeb in person"], 1, 4, "Maratha Empire", "shivaji", ""),
    ("Near which fort was Afzal Khan killed in 1659?", ["Pratapgad", "Sinhagad", "Panhala", "Vishalgad"], 1, 3, "Maratha Empire", "shivaji", ""),
    ("What was Shivaji's council of eight ministers called?", ["Ashta Pradhan", "Navaratna", "Panch Pradhan", "Majlis-i-Khalwat"], 1, 2, "Maratha Empire", "shivaji; administration", ""),
    ("Who was appointed Peshwa by Shahu in 1713?", ["Balaji Vishwanath", "Baji Rao I", "Nana Saheb", "Madhav Rao I"], 1, 4, "Maratha Empire", "peshwa", ""),
    ("The Third Battle of Panipat (1761) was fought between the Marathas and whom?", ["Ahmad Shah Abdali", "Nadir Shah", "The British", "Akbar II"], 1, 2, "Maratha Empire", "panipat", ""),
    ("Tanaji Malusare is remembered for capturing which fort?", ["Sinhagad (Kondhana)", "Raigad", "Purandar", "Torna"], 1, 3, "Maratha Empire", "shivaji", ""),
    ("Who succeeded Shivaji as Chhatrapati in 1680?", ["Sambhaji", "Rajaram", "Shahu", "Tarabai"], 1, 3, "Maratha Empire", "", ""),
    ("The Battle of Plassey (1757) was fought between the East India Company and whom?", ["Siraj-ud-Daulah", "Mir Qasim", "Tipu Sultan", "Haidar Ali"], 1, 2, "Colonial India", "plassey; east india company", "Robert Clive led the Company's forces."),
    ("Rani Lakshmibai was the queen of which state?", ["Jhansi", "Gwalior", "Kittur", "Awadh"], 1, 1, "Freedom Struggle", "1857", ""),
    ("Where did the Revolt of 1857 break out on 10 May 1857?", ["Meerut", "Delhi", "Lucknow", "Kanpur"], 1, 2, "Freedom Struggle", "1857", ""),
    ("Who led the Revolt of 1857 at Kanpur?", ["Nana Saheb", "Kunwar Singh", "Begum Hazrat Mahal", "Bahadur Shah Zafar"], 1, 3, "Freedom Struggle", "1857", ""),
    ("Kittur Rani Chennamma fought against which power?", ["British East India Company", "Mughal Empire", "Portuguese", "Marathas"], 1, 2, "Freedom Struggle", "karnataka", ""),
    ("In which year was the Indian National Congress founded?", ["1885", "1857", "1905", "1919"], 1, 1, "Freedom Struggle", "congress", ""),
    ("Which retired British civil servant is credited with founding the Indian National Congress?", ["A. O. Hume", "Lord Curzon", "Annie Besant", "Lord Ripon"], 1, 2, "Freedom Struggle", "congress", ""),
    ("The Partition of Bengal (1905) was carried out under which Viceroy?", ["Lord Curzon", "Lord Ripon", "Lord Minto", "Lord Mountbatten"], 1, 2, "Freedom Struggle", "swadeshi", ""),
    ("Which two leaders were members of the Lal-Bal-Pal trio?", ["Lala Lajpat Rai", "Bipin Chandra Pal", "Gopal Krishna Gokhale", "Dadabhai Naoroji"], 2, 2, "Freedom Struggle", "extremists", "The third member was Bal Gangadhar Tilak."),
    ("Who said 'Swaraj is my birthright and I shall have it'?", ["Bal Gangadhar Tilak", "Mahatma Gandhi", "Jawaharlal Nehru", "Subhas Chandra Bose"], 1, 1, "Freedom Struggle", "tilak", ""),
    ("In which year did the Jallianwala Bagh massacre take place?", ["1919", "1920", "1905", "1942"], 1, 1, "Freedom Struggle", "jallianwala", ""),
    ("Who ordered the firing at Jallianwala Bagh?", ["Brigadier-General Reginald Dyer", "Lord Chelmsford", "Michael O'Dwyer", "Lord Irwin"], 1, 2, "Freedom Struggle", "jallianwala", ""),
    ("Where was Gandhi's first satyagraha in India?", ["Champaran", "Kheda", "Ahmedabad", "Bardoli"], 1, 3, "Freedom Struggle", "gandhi", ""),
    ("The Non-Cooperation Movement was withdrawn after which incident?", ["Chauri Chaura", "Jallianwala Bagh", "Kakori", "Dandi March"], 1, 3, "Freedom Struggle", "gandhi", ""),
    ("The Dandi March of 1930 was a protest against what?", ["The salt tax", "The Partition of Bengal", "The Rowlatt Act", "The Simon Commission"], 1, 1, "Freedom Struggle", "gandhi; civil disobedience", ""),
    ("Who led the Bardoli Satyagraha of 1928 and earned the title 'Sardar'?", ["Vallabhbhai Patel", "Rajendra Prasad", "Jawaharlal Nehru", "C. Rajagopalachari"], 1, 2, "Freedom Struggle", "patel", ""),
    ("In which year was the Quit India Movement launched?", ["1942", "1930", "1920", "1947"], 1, 1, "Freedom Struggle", "quit india", ""),
    ("The slogan 'Do or Die' is associated with which movement?", ["Quit India Movement", "Non-Cooperation Movement", "Civil Disobedience Movement", "Swadeshi Movement"], 1, 2, "Freedom Struggle", "quit india", ""),
    ("Who led the Indian National Army from 1943?", ["Subhas Chandra Bose", "Rash Behari Bose", "Mohan Singh", "Bhagat Singh"], 1, 3, "Freedom Struggle", "ina", ""),
    ("In which year did Bhagat Singh and Batukeshwar Dutt throw bombs in the Central Legislative Assembly?", ["1929", "1919", "1931", "1942"], 1, 4, "Freedom Struggle", "revolutionaries", ""),
    ("In which year were Bhagat Singh, Rajguru and Sukhdev executed?", ["1931", "1929", "1928", "1935"], 1, 3, "Freedom Struggle", "revolutionaries", ""),
    ("V. D. Savarkar was imprisoned in the Cellular Jail at which place?", ["Port Blair", "Mandalay", "Yerwada", "Ratnagiri"], 1, 2, "Freedom Struggle", "savarkar; cellular jail", ""),
    ("What title did V. D. Savarkar give his history of 1857?", ["The Indian War of Independence", "The Discovery of India", "Hind Swaraj", "Gita Rahasya"], 1, 4, "Freedom Struggle", "savarkar; 1857", ""),
    ("Who wrote Hind Swaraj?", ["Mahatma Gandhi", "Bal Gangadhar Tilak", "V. D. Savarkar", "Sri Aurobindo"], 1, 3, "Freedom Struggle", "gandhi", ""),
    ("The Poona Pact (1932) was signed between Gandhi and whom?", ["B. R. Ambedkar", "Muhammad Ali Jinnah", "Lord Irwin", "Ramsay MacDonald"], 1, 3, "Freedom Struggle", "ambedkar", ""),
    ("In which year was the Gandhi-Irwin Pact signed?", ["1931", "1930", "1932", "1935"], 1, 4, "Freedom Struggle", "gandhi", ""),
    ("Why was the Simon Commission boycotted?", ["It had no Indian member", "It proposed partition", "It banned the Congress", "It raised the salt tax"], 1, 3, "Freedom Struggle", "simon commission", ""),
    ("Which Congress session declared Purna Swaraj as its goal?", ["Lahore, 1929", "Lucknow, 1916", "Surat, 1907", "Karachi, 1931"], 1, 4, "Freedom Struggle", "congress", ""),
    ("In which year did the Surat Split of the Congress take place?", ["1907", "1916", "1905", "1929"], 1, 4, "Freedom Struggle", "congress", ""),
    ("The Lucknow Pact of 1916 was between the Congress and whom?", ["The Muslim League", "The British Government", "The Hindu Mahasabha", "The Swaraj Party"], 1, 4, "Freedom Struggle", "congress", ""),
    ("Which two were moderate leaders of the Indian National Congress?", ["Gopal Krishna Gokhale", "Dadabhai Naoroji", "Bal Gangadhar Tilak", "Bipin Chandra Pal"], 2, 3, "Freedom Struggle", "moderates", ""),
    ("Who is known as the 'Grand Old Man of India'?", ["Dadabhai Naoroji", "Gopal Krishna Gokhale", "Bal Gangadhar Tilak", "Motilal Nehru"], 1, 2, "", "", ""),
    ("Who is best known for the 'Drain Theory' of British economic exploitation?", ["Dadabhai Naoroji", "M. G. Ranade", "Gopal Krishna Gokhale", "Pherozeshah Mehta"], 1, 4, "", "", ""),
    ("In which year was the Rowlatt Act passed?", ["1919", "1909", "1935", "1942"], 1, 4, "", "", ""),
    ("Who was the Viceroy when India became independent?", ["Lord Mountbatten", "Lord Wavell", "Lord Linlithgow", "Lord Irwin"], 1, 2, "", "", ""),
    ("On which date did India become independent?", ["15 August 1947", "26 January 1950", "26 November 1949", "30 January 1948"], 1, 1, "", "", ""),
    ("On which date did the Constitution of India come into effect?", ["26 January 1950", "15 August 1947", "26 November 1949", "2 October 1950"], 1, 1, "", "", ""),
    ("Who chaired the Drafting Committee of the Constitution of India?", ["B. R. Ambedkar", "Rajendra Prasad", "Jawaharlal Nehru", "Vallabhbhai Patel"], 1, 1, "", "", ""),
    ("Who was the elected President of the Constituent Assembly?", ["Rajendra Prasad", "B. R. Ambedkar", "Sachchidananda Sinha", "Vallabhbhai Patel"], 1, 3, "Modern India", "constitution", "Sachchidananda Sinha was the interim president."),
    ("Who led the integration of the princely states after independence?", ["Vallabhbhai Patel", "Jawaharlal Nehru", "Maulana Azad", "C. Rajagopalachari"], 1, 1, "Modern India", "integration", ""),
    ("Who was the only Indian Governor-General of independent India?", ["C. Rajagopalachari", "Rajendra Prasad", "Vallabhbhai Patel", "Jawaharlal Nehru"], 1, 4, "Modern India", "", ""),
    ("Operation Polo (1948) integrated which princely state?", ["Hyderabad", "Junagadh", "Jammu and Kashmir", "Travancore"], 1, 3, "Modern India", "integration", ""),
]

DESC = [
    ("Write a note on the Cellular Jail in Port Blair.", "Built by the British in Port Blair (completed 1906) with solitary cells in seven wings; used to isolate political prisoners such as V. D. Savarkar; harsh labour and conditions; prisoners' hunger strikes; now a national memorial.", 1, 5, "Freedom Struggle", "cellular jail"),
    ("Describe the main features of Harappan town planning.", "Grid-pattern streets; covered drains; citadel and lower town; standardised baked bricks; Great Bath at Mohenjo-daro; granaries and dockyard at Lothal.", 2, 5, "Ancient India", "harappa"),
    ("Explain the significance of Ashoka's Dhamma.", "A moral code rather than a religion; tolerance, non-violence and respect for elders; welfare works; spread through edicts and Dhamma Mahamattas; aimed to hold a diverse empire together.", 3, 10, "Ancient India", "ashoka"),
    ("Discuss Mauryan administration as described in the Arthashastra.", "King at the centre with council of ministers; provinces under princes; officials for revenue, trade and justice; espionage system; detailed rules for taxation and state control of economy.", 4, 10, "Ancient India", "maurya"),
    ("Why is the Gupta period often called a golden age?", "Political stability; advances in science and mathematics (Aryabhata); literature (Kalidasa); art and temple architecture; flourishing trade; note that the label is debated by historians.", 2, 5, "Ancient India", "gupta"),
    ("Describe the achievements of Rajaraja Chola I and Rajendra Chola I.", "Expansion to Sri Lanka and the Maldives; naval expedition to South-East Asia; Gangaikonda Cholapuram; Brihadeeswarar Temple; efficient local self-government.", 3, 10, "South India", "chola"),
    ("Explain the market reforms of Alauddin Khalji.", "Fixed prices for grain and goods; separate markets; officials (shahna) to supervise; granaries; aimed at maintaining a large army at low cost.", 4, 5, "Medieval India", "delhi sultanate"),
    ("Evaluate the policies of Muhammad bin Tughlaq.", "Transfer of capital to Daulatabad; token currency; taxation in the Doab; planned expeditions; ambitious ideas, poor execution, leading to unrest.", 5, 10, "Medieval India", "delhi sultanate"),
    ("Describe Akbar's policy of Sulh-i-kul.", "Universal peace and tolerance; abolition of jizya and pilgrim tax; debates at the Ibadat Khana; Rajput alliances; Din-i-Ilahi as a personal order.", 3, 10, "Medieval India", "mughal"),
    ("Write a note on the Mansabdari system.", "Ranks (zat and sawar) for nobles and officers; tied to salary and troops; jagirs as payment; introduced in its developed form by Akbar.", 4, 5, "Medieval India", "mughal"),
    ("Describe the administration of Shivaji Maharaj.", "Ashta Pradhan council; forts as centres of defence; revenue system (chauth and sardeshmukhi); disciplined army and navy; welfare of peasants.", 2, 10, "Maratha Empire", "shivaji"),
    ("Explain the causes and consequences of the Third Battle of Panipat.", "Maratha expansion to the north; Abdali's invasions; alliances and supply problems; heavy Maratha losses; weakened Maratha power and opened the way for British expansion.", 4, 10, "Maratha Empire", "panipat"),
    ("Describe the contribution of Krishnadevaraya to the Vijayanagara Empire.", "Military victories over the Bahmani successors and Gajapatis; patron of literature (Ashtadiggajas, Amuktamalyada); temple building; strong administration.", 3, 5, "South India", "vijayanagara"),
    ("Explain the causes of the Revolt of 1857.", "Political annexations (Doctrine of Lapse); economic exploitation; social and religious fears; military grievances including greased cartridges.", 2, 10, "Freedom Struggle", "1857"),
    ("Write a note on Kittur Rani Chennamma.", "Queen of Kittur in present-day Karnataka; resisted the British in 1824 after the Doctrine of Lapse-style takeover attempt; early armed resistance; captured and died in 1829.", 1, 5, "Freedom Struggle", "karnataka"),
    ("Describe the Swadeshi Movement.", "Response to the Partition of Bengal (1905); boycott of foreign goods; national education; Indian industries; led by Tilak, Lajpat Rai, Bipin Chandra Pal and Aurobindo.", 3, 5, "Freedom Struggle", "swadeshi"),
    ("Explain the significance of the Dandi March.", "Began the Civil Disobedience Movement in 1930; mass participation including women; challenged the salt monopoly; drew international attention.", 2, 5, "Freedom Struggle", "gandhi; civil disobedience"),
    ("Discuss the role of revolutionaries such as Bhagat Singh in the freedom struggle.", "Hindustan Socialist Republican Association; Assembly bomb case; trial used to spread ideas; execution in 1931 inspired youth.", 4, 10, "Freedom Struggle", "revolutionaries"),
    ("Explain the causes and impact of the Quit India Movement.", "Failure of the Cripps Mission; wartime conditions; 'Do or Die' call in 1942; arrests of leaders; widespread underground activity; showed that British rule could not continue for long.", 3, 10, "Freedom Struggle", "quit india"),
    ("Describe the integration of the princely states after independence.", "Instrument of Accession; role of Patel and V. P. Menon; Junagadh, Hyderabad (Operation Polo) and Kashmir; creation of a unified India.", 5, 10, "Modern India", "integration"),
]


def shuffled_mcq(rng):
    rows = []
    for i, (q, opts, ncorrect, diff, topic, tags, expl) in enumerate(MCQ, start=1):
        order = list(range(len(opts)))
        rng.shuffle(order)
        shuffled = [opts[k] for k in order]
        correct = sorted(order.index(k) + 1 for k in range(ncorrect))
        subject = "Indian History" if topic else ""
        rows.append({
            "slNo": i, "question": q, "options": shuffled, "correct": ",".join(str(c) for c in correct),
            "difficulty": diff, "marks": 2 if ncorrect > 1 else (1 if diff < 4 else 2),
            "notes": "", "subject": subject, "topic": topic, "tags": tags, "explanation": expl,
            "source": SOURCE if topic else "",
        })
    return rows


def desc_rows():
    out = []
    for i, (q, a, d, m, topic, tags) in enumerate(DESC, start=1):
        out.append({"slNo": i, "question": q, "answer": a, "difficulty": d, "marks": m, "notes": "",
                     "subject": "Indian History" if topic else "", "topic": topic, "tags": tags,
                     "source": SOURCE if topic else ""})
    return out


def style_headers(ws, base, extra):
    ws.append(base + extra)
    for c, cell in enumerate(ws[1], start=1):
        cell.fill = DARK if c <= len(base) else LIGHT
        cell.font = WHITE
        cell.alignment = Alignment(wrap_text=True, vertical="center")
    ws.freeze_panes = "A2"
    widths = {"Questions": 60, "Answers": 60, "Explanation": 40, "Tags": 22, "Notes/Comment": 24}
    for c, name in enumerate(base + extra, start=1):
        ws.column_dimensions[ws.cell(1, c).column_letter].width = widths.get(name, 16)


def add_validation(ws, col_letter, rows=5000):
    dv = DataValidation(type="list", formula1='"1,2,3,4,5"', allow_blank=False,
                        error="Choose a difficulty from 1 to 5", errorTitle="Difficulty")
    dv.add(f"{col_letter}2:{col_letter}{rows}")
    ws.add_data_validation(dv)


def instructions(wb):
    ws = wb.create_sheet("Instructions")
    lines = [
        ("Question bank template", True),
        ("Fill the 'MCQ Questions' and 'Descriptive Questions' sheets. Either sheet may be empty.", False),
        ("Dark teal headers are the original columns. Light teal headers are optional extra columns; you may delete them.", False),
        ("Questions: required, up to 4,000 characters.", False),
        ("Option 1-6: fill from left to right without gaps; at least Option 1 and Option 2; options must be different.", False),
        ("Correct Answer: the option number (2), several numbers for multiple answers (1,3), 'Option 2', or the exact option text.", False),
        ("Difficulty Level (1-5): 1 very easy, 3 moderate, 5 very hard.", False),
        ("Marks: positive number with up to 2 decimals. Blank = 1 for MCQs and 5 for descriptive questions.", False),
        ("Notes/Comment: internal note for setters; never printed on the question paper.", False),
        ("Subject, Topic, Tags: optional. Separate tags with semicolons, e.g. savarkar; 1857. Blank = 'Untagged (Others)'.", False),
        ("Answers (descriptive): model answer or marking points, up to 10,000 characters. Printed only in the answer key.", False),
        ("Limits: 5 MB and 5,000 rows per file. Duplicates are detected and never inserted.", False),
    ]
    for text, bold in lines:
        ws.append([text])
        ws.cell(ws.max_row, 1).font = Font(bold=bold, size=14 if bold else 11)
    ws.column_dimensions["A"].width = 120


def mcq_cells(r):
    opts = r["options"] + [""] * (6 - len(r["options"]))
    return [r["slNo"], r["question"], opts[0], opts[1], opts[2], opts[3], r["correct"], r["difficulty"],
            r["marks"], r["notes"], opts[4], opts[5], r["subject"], r["topic"], r["tags"], r["explanation"], r["source"]]


def desc_cells(r):
    return [r["slNo"], r["question"], r["answer"], r["difficulty"], r["marks"], r["notes"],
            r["subject"], r["topic"], r["tags"], r["source"]]


def workbook(mcq, desc, expected=None):
    wb = Workbook()
    ws = wb.active
    ws.title = "MCQ Questions"
    style_headers(ws, MCQ_HEADERS, MCQ_EXTRA + (["Expected Result"] if expected else []))
    for r in mcq:
        ws.append(mcq_cells(r) + ([r["expected"]] if expected else []))
    add_validation(ws, "H")
    wd = wb.create_sheet("Descriptive Questions")
    style_headers(wd, DESC_HEADERS, DESC_EXTRA + (["Expected Result"] if expected else []))
    for r in desc:
        wd.append(desc_cells(r) + ([r["expected"]] if expected else []))
    add_validation(wd, "D")
    instructions(wb)
    return wb


def duplicates_rows(mcq, desc):
    base = next(r for r in mcq if r["question"].startswith("Where was Shivaji"))
    conflict_base = next(r for r in mcq if r["question"].startswith("Who built the Taj Mahal"))
    norm = dict(base, slNo=2, question="  where WAS shivaji maharaj crowned chhatrapati in 1674 ", expected="duplicate")
    reordered = dict(base, slNo=3, options=list(reversed(base["options"])), expected="duplicate")
    rev_correct = [len(base["options"]) + 1 - int(c) for c in base["correct"].split(",")]
    reordered["correct"] = ",".join(str(c) for c in sorted(rev_correct))
    wrong = [str(i) for i in range(1, 5) if str(i) not in conflict_base["correct"].split(",")][0]
    rows = [
        dict(base, slNo=1, expected="duplicate"),
        norm,
        reordered,
        dict(conflict_base, slNo=4, correct=wrong, expected="answer_conflict"),
        {"slNo": 5, "question": "Who composed the national song Vande Mataram?", "options": ["Rabindranath Tagore", "Bankim Chandra Chattopadhyay", "Sarojini Naidu", "Subramania Bharati"],
         "correct": "2", "difficulty": 2, "marks": 1, "notes": "", "subject": "Indian History", "topic": "Freedom Struggle", "tags": "literature", "explanation": "It appears in the novel Anandamath.", "source": "Duplicates test", "expected": "new"},
        {"slNo": 6, "question": "Who composed the national song Vande Mataram?", "options": ["Rabindranath Tagore", "Bankim Chandra Chattopadhyay", "Sarojini Naidu", "Subramania Bharati"],
         "correct": "2", "difficulty": 2, "marks": 1, "notes": "", "subject": "", "topic": "", "tags": "", "explanation": "", "source": "", "expected": "duplicate_in_file"},
        {"slNo": 7, "question": "Which two of these were founded by Annie Besant and Tilak respectively in 1916?", "options": ["Home Rule League (Madras)", "Home Rule League (Poona)", "Ghadar Party", "Swaraj Party"],
         "correct": "1,2", "difficulty": 4, "marks": 2, "notes": "", "subject": "Indian History", "topic": "Freedom Struggle", "tags": "home rule", "explanation": "", "source": "Duplicates test", "expected": "new"},
        {"slNo": 8, "question": "Which city hosted the first session of the Indian National Congress?", "options": ["Bombay", "Calcutta", "Madras", "Poona"],
         "correct": "5", "difficulty": 2, "marks": 1, "notes": "", "subject": "", "topic": "", "tags": "", "explanation": "", "source": "", "expected": "invalid"},
        {"slNo": 9, "question": "Which Mughal emperor was the son of Humayun?", "options": ["Akbar", "Babur", "Jahangir", "Shah Jahan"],
         "correct": "1", "difficulty": 7, "marks": 1, "notes": "", "subject": "", "topic": "", "tags": "", "explanation": "", "source": "", "expected": "invalid"},
        {"slNo": 10, "question": "This row has only one option.", "options": ["Only option", "", "", ""],
         "correct": "1", "difficulty": 1, "marks": 1, "notes": "", "subject": "", "topic": "", "tags": "", "explanation": "", "source": "", "expected": "invalid"},
        {"slNo": 11, "question": "The first session of the Indian National Congress was held in which city?", "options": ["Bombay", "Calcutta", "Madras", "Lahore"],
         "correct": "1", "difficulty": 2, "marks": "", "notes": "Blank marks should become 1", "subject": "Indian History", "topic": "Freedom Struggle", "tags": "congress", "explanation": "", "source": "Duplicates test", "expected": "new"},
    ]
    cell = next(r for r in desc if r["question"].startswith("Write a note on the Cellular Jail"))
    drows = [
        dict(cell, slNo=1, question="Write a note on the Cellular Jail in Port Blair", expected="duplicate"),
        {"slNo": 2, "question": "Write a short note on the Ghadar Movement.", "answer": "Founded 1913 in the United States by Indian emigrants; Lala Har Dayal and Sohan Singh Bhakna; newspaper Ghadar; attempted uprising in 1915.",
         "difficulty": 3, "marks": 5, "notes": "", "subject": "Indian History", "topic": "Freedom Struggle", "tags": "ghadar", "source": "Duplicates test", "expected": "new"},
    ]
    return rows, drows


def api_mcq(r, row):
    return {"row": row, "slNo": str(r["slNo"]), "question": r["question"], "options": [o for o in r["options"]] + [""] * (6 - len(r["options"])),
            "correctAnswer": str(r["correct"]), "difficulty": str(r["difficulty"]), "marks": "" if r["marks"] == "" else str(r["marks"]),
            "notes": r["notes"], "subject": r["subject"], "topic": r["topic"], "tags": r["tags"], "explanation": r["explanation"], "source": r["source"]}


def api_desc(r, row):
    return {"row": row, "slNo": str(r["slNo"]), "question": r["question"], "answer": r["answer"], "difficulty": str(r["difficulty"]),
            "marks": str(r["marks"]), "notes": r["notes"], "subject": r["subject"], "topic": r["topic"], "tags": r["tags"], "source": r["source"]}


def sql_str(v):
    if v is None or v == "":
        return "NULL"
    if isinstance(v, (int, float)):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


def main():
    rng = random.Random(2026)
    mcq = shuffled_mcq(rng)
    desc = desc_rows()
    untagged = sum(1 for r in mcq if not r["topic"]) + sum(1 for r in desc if not r["topic"])
    assert len(mcq) == 100 and len(desc) == 20, (len(mcq), len(desc))
    assert untagged == 7, untagged
    samples = os.path.join(ROOT, "data", "samples")
    os.makedirs(samples, exist_ok=True)

    workbook([], []).save(os.path.join(samples, "question_bank_template.xlsx"))
    web_tpl = os.path.join(ROOT, "apps", "web", "public", "templates")
    os.makedirs(web_tpl, exist_ok=True)
    workbook([], []).save(os.path.join(web_tpl, "question_bank_template.xlsx"))
    workbook(mcq, desc).save(os.path.join(samples, "sample_question_bank_indian_history.xlsx"))
    dmcq, ddesc = duplicates_rows(mcq, desc)
    workbook(dmcq, ddesc, expected=True).save(os.path.join(samples, "sample_import_duplicates_test.xlsx"))

    # Seed SQL for the test tables
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    lines = ["-- Generated by data/samples/generate_sample_question_bank.py. Loads the editable test tables (spec 3.6).",
             "-- Apply with: npx wrangler d1 execute qp-staging --remote --file db/seeds/test_questions_seed.sql",
             "-- or use the 'Reset test data' button / `qpctl test-data reset`, which loads the same rows."]
    for r in mcq:
        o = r["options"] + [""] * (6 - len(r["options"]))
        vals = [str(uuid.uuid4()), r["slNo"], r["question"], *o, r["correct"], r["difficulty"], r["marks"], r["notes"],
                r["subject"], r["topic"], r["tags"], r["explanation"], r["source"], now, now]
        lines.append("INSERT INTO test_mcq_questions(id, sl_no, question, option_1, option_2, option_3, option_4, option_5, option_6, "
                     "correct_answer, difficulty, marks, notes, subject, topic, tags, explanation, source, created_at, updated_at) VALUES ("
                     + ", ".join(sql_str(v) for v in vals) + ");")
    for r in desc:
        vals = [str(uuid.uuid4()), r["slNo"], r["question"], r["answer"], r["difficulty"], r["marks"], r["notes"],
                r["subject"], r["topic"], r["tags"], r["source"], now, now]
        lines.append("INSERT INTO test_descriptive_questions(id, sl_no, question, answer, difficulty, marks, notes, subject, topic, tags, "
                     "source, created_at, updated_at) VALUES (" + ", ".join(sql_str(v) for v in vals) + ");")
    with open(os.path.join(ROOT, "db", "seeds", "test_questions_seed.sql"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")

    seed = {"mcq": [], "descriptive": []}
    for r in mcq:
        o = r["options"] + [""] * (6 - len(r["options"]))
        seed["mcq"].append({"slNo": r["slNo"], "question": r["question"], "option1": o[0], "option2": o[1], "option3": o[2], "option4": o[3],
                            "option5": o[4], "option6": o[5], "correctAnswer": r["correct"], "difficulty": r["difficulty"],
                            "marks": r["marks"], "notes": r["notes"], "subject": r["subject"], "topic": r["topic"], "tags": r["tags"],
                            "explanation": r["explanation"], "source": r["source"]})
    for r in desc:
        seed["descriptive"].append({"slNo": r["slNo"], "question": r["question"], "answer": r["answer"], "difficulty": r["difficulty"],
                                    "marks": r["marks"], "notes": r["notes"], "subject": r["subject"], "topic": r["topic"],
                                    "tags": r["tags"], "source": r["source"]})
    with open(os.path.join(ROOT, "apps", "api", "internal", "service", "testdata_seed.json"), "w", encoding="utf-8") as f:
        json.dump(seed, f, ensure_ascii=False, indent=1)

    fixtures = os.path.join(ROOT, "apps", "api", "internal", "httpapi", "testdata")
    os.makedirs(fixtures, exist_ok=True)
    with open(os.path.join(fixtures, "sample_bank.json"), "w", encoding="utf-8") as f:
        json.dump({"mcq": [api_mcq(r, i + 2) for i, r in enumerate(mcq)], "descriptive": [api_desc(r, i + 2) for i, r in enumerate(desc)]}, f, ensure_ascii=False, indent=1)
    with open(os.path.join(fixtures, "duplicates_test.json"), "w", encoding="utf-8") as f:
        json.dump({"mcq": [dict(api_mcq(r, i + 2), expected=r["expected"]) for i, r in enumerate(dmcq)],
                   "descriptive": [dict(api_desc(r, i + 2), expected=r["expected"]) for i, r in enumerate(ddesc)]}, f, ensure_ascii=False, indent=1)
    by_diff = {d: sum(1 for r in mcq if r["difficulty"] == d) for d in range(1, 6)}
    print("MCQs per difficulty:", by_diff, "| descriptive:", len(desc), "| untagged rows:", untagged)
    print("Wrote sample files, seed SQL and fixtures.")


if __name__ == "__main__":
    main()
