// Every page reads the posts through here. A post with a "publishAt" time (e.g. "2027-01-01T06:30:00+11:00",
// keep the timezone) is left off the whole site until a build that runs after that moment. Nothing publishes it by
// itself: a push, or the rebuild that follows a new podcast episode, has to happen after that time.
import all from '../data/blog-posts.json';

const builtAt = Date.now();

export default all.filter((post) => {
  const publishAt = (post as { publishAt?: string }).publishAt;
  return !publishAt || Date.parse(publishAt) <= builtAt;
});
