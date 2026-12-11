# Drinks wheel

A phone-friendly party game. Photograph the drinks on the table, let the page number them, then spin a wheel to see who drinks what. When a glass is finished, it comes off the wheel and is wiped off the photo.

**Play it:** [https://raul-gharu.github.io/drinks-wheel/](https://raul-gharu.github.io/drinks-wheel/)

Drink responsibly.

## How to play

1. Add the people at the table. The page starts with Raul, Jacob, Aayush and Jujhar. You can rename, remove, add and reorder them.
2. Take a photo or choose one. There is also **Try the example photo**, which loads the table picture in `assets/numbered_drinks.jpg`.
3. Check the numbers. Tap an empty spot to add a drink, tap a number to remove it, and drag a number to move it. Smaller and larger change the outline of the drink you last added, moved or tapped on the outline. That outline is the bit that gets wiped later.
4. Start the game and spin. Turns go in the order of the list.
5. The wheel lands on a number. The photo comes back with a flashing ring around that drink.
6. Answer whether it has been drunk.
   - **Yes, remove N** takes that number off the wheel and wipes the glass out of the photo.
   - **No, keep it on the wheel** leaves it for a later spin.
7. Either answer moves on to the next person. When the last drink is removed, the round ends.

Reset game puts every drink back and restores the photo. A refresh keeps the current round in this browser (the picture is stored on the device, not uploaded).

## How the drinks are found

Everything runs in the browser. There is no account, no API key and no server.

The page looks for round glass rims. It follows strong edges in the photo and votes for likely centres, a bit like a Hough circle transform. Each centre is then grown outwards until the colour looks like the table again, so the outline covers the glass rather than only a highlight in the middle. A second pass with a stricter colour check picks up fainter rims.

TensorFlow.js and the COCO-SSD model (the small MobileNet version) also run on the phone, looking for **cup**, **wine glass** and **bottle**. Detections that the circle pass missed are added. The model weights are downloaded when you play. If that download fails, the circle detector still runs and you can mark anything it skipped by tapping the photo.

The example picture already has red numbered stickers on the glasses from an earlier prototype. Those stickers are part of the photo. The markers this page draws — red, with a white rim — are the ones the wheel uses.

## How a drink is wiped off the photo

Saying yes does not paint a grey oval over the glass. The page copies a patch of nearby table into the drink’s outline, avoiding the other glasses, then runs a short Poisson blend so the wood grain stays and the edge picks up the surrounding light. The number leaves the photo with the glass.

## Privacy

The photo and the state of the round stay in your browser, including local storage so a refresh does not clear the game. Nothing is sent to a server.
