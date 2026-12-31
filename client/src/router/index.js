import { createRouter, createWebHashHistory } from 'vue-router';
import Dashboard from '../views/Dashboard.vue';
import JobsView from '../views/JobsView.vue';
import TableView from '../views/TableView.vue';
import AppliedView from '../views/AppliedView.vue';
import ResumeView from '../views/ResumeView.vue';
import VerifyView from '../views/VerifyView.vue';
import JobDetail from '../views/JobDetail.vue';
import SetupView from '../views/SetupView.vue';
import AcademyLayout from '../views/academy/AcademyLayout.vue';
import AcademyOverview from '../views/academy/AcademyOverview.vue';
import AcademyCourses from '../views/academy/AcademyCourses.vue';
import AcademyCourseDetail from '../views/academy/AcademyCourseDetail.vue';
import AcademyPractice from '../views/academy/AcademyPractice.vue';
import AcademyLibrary from '../views/academy/AcademyLibrary.vue';
import AcademyReports from '../views/academy/AcademyReports.vue';
import { isSetupConfirmed } from '../setupGate';

const routes = [
  { path: '/', name: 'dashboard', component: Dashboard },
  { path: '/resume', name: 'resume', component: ResumeView },
  { path: '/jobs', name: 'jobs', component: JobsView },
  { path: '/table', name: 'table', component: TableView },
  { path: '/applied', name: 'applied', component: AppliedView },
  { path: '/verify', name: 'verify', component: VerifyView },
  { path: '/job/:id', name: 'job-detail', component: JobDetail, props: true },
  { path: '/setup', name: 'setup', component: SetupView },
  {
    path: '/academy',
    component: AcademyLayout,
    children: [
      { path: '', name: 'academy-overview', component: AcademyOverview },
      { path: 'courses', name: 'academy-courses', component: AcademyCourses },
      { path: 'courses/:courseId', name: 'academy-course-detail', component: AcademyCourseDetail, props: true },
      { path: 'practice', name: 'academy-practice', component: AcademyPractice },
      { path: 'library', name: 'academy-library', component: AcademyLibrary },
      { path: 'reports', name: 'academy-reports', component: AcademyReports },
    ],
  },
  { path: '/:pathMatch(.*)*', redirect: '/' },
];

const router = createRouter({
  history: createWebHashHistory(),
  routes,
  scrollBehavior() { return { top: 0 }; },
});

// 每次默认进入门户（根路径 /）时确认初始化状态：未确认则进入初始化向导，确认过则进入数据总览。
// 手动打开向导使用 #/setup?from=menu；已确认用户直接访问 #/setup 时回到数据总览，避免旧路由记忆把默认入口送进向导。
router.beforeEach(async (to) => {
  const fromMenu = String(to.query && to.query.from || '') === 'menu';
  if (to.path === '/') {
    const confirmed = await isSetupConfirmed();
    if (!confirmed) return { path: '/setup', replace: true };
    return true;
  }
  if (to.path === '/setup' && !fromMenu) {
    const confirmed = await isSetupConfirmed();
    if (confirmed) return { path: '/', replace: true };
  }
  return true;
});

export default router;
