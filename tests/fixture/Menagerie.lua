MenagerieDB = {
["settings"] = {
["scale"] = 1,
},
["recipes"] = {
[1] = {
["name"] = "Not the guild table",
},
},
}
MenagerieLog = {
"first line",
"second line",
}
MenagerieGuild = {
["items"] = {
[6238] = {
["tip"] = "Brown Linen Robe\nBinds when equipped\nChest\nRequires Level 5\n",
["name"] = "Brown Linen Robe",
["icon"] = 132660,
["quality"] = 2,
},
[2320] = {
["name"] = "Coarse Thread",
["icon"] = 133648,
["quality"] = 12,
},
[2996] = {
["tip"] = "Bolt of Linen Cloth\nCrafting Reagent\n",
["icon"] = 132889,
["name"] = "Bolt of Linen Cloth",
["quality"] = 3,
},
[5001] = {
["name"] = "Crème Brûlée",
["icon"] = 133950,
["quality"] = "x",
},
[4500] = {
["name"] = "Mystery Item",
},
[159] = {
["name"] = "Refreshing Spring Water",
["icon"] = 132794,
["quality"] = 0,
},
},
["version"] = 1,
["professions"] = {
[197] = "Tailoring",
[171] = "Alchemy",
},
["recipes"] = {
[7623] = {
["outputQty"] = 1,
["output"] = 6238,
["name"] = "Brown Linen Robe",
["tip"] = "Brown Linen Robe\nSays \"hi\" from C:\\Temp\tend",
["reagents"] = {
{
2996,
3,
},
{
2320,
1,
},
},
},
[2385] = {
["outputQty"] = 1,
["name"] = "Enchant Bracer - Minor Health",
["tip"] = "Permanently adds 5 health to a bracer.",
["reagents"] = {
{
2996,
2,
},
},
},
[3000] = {
["outputQty"] = 1,
["output"] = 159,
["name"] = "Spring Water Mix",
["reagents"] = {
{
2320,
1,
},
},
},
[4000] = {
["outputQty"] = 1,
["incomplete"] = true,
["name"] = "Mystery Brew",
["reagents"] = {
},
},
[5000] = {
["outputQty"] = 5,
["output"] = 5001,
["name"] = "Crème Brûlée",
["reagents"] = {
{
159,
2,
},
{
2996,
1,
},
{
2320,
4,
},
},
},
[10] = {
["outputQty"] = 1,
["output"] = 159,
["name"] = "Early Recipe",
["reagents"] = {
{
159,
1,
},
},
},
},
["members"] = {
["Bo Sample"] = {
[197] = {
["recipes"] = {
7623,
},
["savedAt"] = 1795000000,
},
},
["Ana Example"] = {
[197] = {
["recipes"] = {
7623,
2385,
10,
2385,
9999,
},
["savedAt"] = 1795383147,
},
[171] = {
["recipes"] = {
5000,
3000,
},
["savedAt"] = 1795383200,
},
},
["Åsa"] = {
[171] = {
["recipes"] = {
4000,
3000,
},
["savedAt"] = 1795383300,
},
},
},
}
