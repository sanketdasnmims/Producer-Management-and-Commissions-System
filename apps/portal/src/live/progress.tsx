import { EstimateForm, Goals, Load, Page, type Progress, RankingTable, ScoreCard } from '@pmc/ui';
import { usePageLabel } from '../settings.js';

export const ProgressPage = () => (
  <Page
    title={usePageLabel('progress')}
    lead="How you are doing, and what would raise it. None of this changes your pay."
  >
    <Load<Progress> path="/me/progress">
      {(progress) => (
        <>
          <ScoreCard score={progress.score} withTeam={progress.withTeam} />
          <div className="even">
            <Goals path="/me" progress={progress} />
            {progress.rankingOn ? <RankingTable progress={progress} you="You" /> : null}
          </div>
        </>
      )}
    </Load>
  </Page>
);

export const EarningsPage = () => (
  <Page
    title={usePageLabel('earnings')}
    lead="Try a sale before you make it. Nothing here is saved or sent."
  >
    <EstimateForm path="/me" />
  </Page>
);
