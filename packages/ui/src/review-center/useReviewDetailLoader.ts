// 对象详情数据（Git 评论 / 本地修复层 / MR diff）的唯一 owner：页面只做装配，
// 打开详情与回复 / resolve / 发布后的刷新都走这里，避免第二条写入路径。
import { useCallback, useRef, useState } from "react";
import type { GitCommentFix, PullRequestComment, PullRequestFileSnapshot } from "./contract.js";
import {
  locationOfObject,
  type PullRequestLocationShape,
  type ReviewObject,
} from "./reviewCenterModel.js";
import type { useReviewCenter } from "./useReviewCenter.js";

type CenterShape = ReturnType<typeof useReviewCenter>;

interface UseReviewDetailLoaderParams {
  center: CenterShape;
  /** 拉取失败时的可见提示（评论拉不到不能与「没有评论」混淆）。 */
  onError: (message: string) => void;
}

export function useReviewDetailLoader({ center, onError }: UseReviewDetailLoaderParams) {
  const [comments, setComments] = useState<PullRequestComment[]>([]);
  const [commentFixes, setCommentFixes] = useState<Record<string, GitCommentFix>>({});
  const [mrFiles, setMrFiles] = useState<PullRequestFileSnapshot[] | null>(null);
  const [loadingRemote, setLoadingRemote] = useState(false);
  // 拉取失败原因（null = 未失败）：详情据此区分「没有内容」与「没拉到」，失败可重试。
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [mrFilesError, setMrFilesError] = useState<string | null>(null);
  // 详情加载序号：快速切换对象时丢弃过期响应。
  const detailSeq = useRef(0);

  const loadComments = useCallback(
    async (
      location: PullRequestLocationShape,
    ): Promise<{ comments: PullRequestComment[]; error: string | null }> => {
      try {
        return { comments: await center.loadMrComments(location), error: null };
      } catch (thrown) {
        const reason = thrown instanceof Error ? thrown.message : String(thrown);
        onError(`拉取 Git 评论失败：${reason}`);
        return { comments: [], error: reason };
      }
    },
    [center, onError],
  );

  /** 打开对象详情：清空旧数据，拉一次评论 / 修复层 / diff。
   *  修复（v7.2 拆分详情区时丢失，依据：打开详情只有修复层读取、无评论请求）：
   *  打开详情必须拉一次评论与 diff，否则「Git 评论」恒为 0。 */
  const openDetail = useCallback(
    async (obj: ReviewObject) => {
      setComments([]);
      setCommentFixes({});
      setMrFiles(null);
      setCommentsError(null);
      setMrFilesError(null);
      const seq = ++detailSeq.current;
      const location = locationOfObject(obj);
      setLoadingRemote(true);
      try {
        if (obj.kind === "pull-request" && location) {
          const [nextComments, nextFixes] = await Promise.all([
            loadComments(location),
            // 本地修复层读取失败（旧 Host 无此方法等）不能连带挡住评论展示。
            center.listCommentFixes(location).catch(() => ({})),
          ]);
          if (seq === detailSeq.current) {
            setComments(nextComments.comments);
            setCommentsError(nextComments.error);
            setCommentFixes(nextFixes);
          }
          const files = await center
            .loadMrFiles(location)
            .then((result) => ({ files: result, error: null as string | null }))
            .catch((thrown: unknown) => ({
              files: null,
              error: thrown instanceof Error ? thrown.message : String(thrown),
            }));
          if (seq === detailSeq.current) {
            setMrFiles(files.files);
            setMrFilesError(files.error);
          }
        }
      } finally {
        if (seq === detailSeq.current) setLoadingRemote(false);
      }
    },
    [center, loadComments],
  );

  /** 回复 / resolve / 发布后刷新当前对象的评论与修复层（diff 不重置）。 */
  const reloadDetail = useCallback(
    async (obj: ReviewObject) => {
      const location = locationOfObject(obj);
      if (obj.kind !== "pull-request" || !location) return;
      const nextComments = await loadComments(location);
      setComments(nextComments.comments);
      setCommentsError(nextComments.error);
      setCommentFixes(await center.listCommentFixes(location));
    },
    [center, loadComments],
  );

  return {
    comments,
    commentFixes,
    mrFiles,
    loadingRemote,
    commentsError,
    mrFilesError,
    openDetail,
    reloadDetail,
  };
}
