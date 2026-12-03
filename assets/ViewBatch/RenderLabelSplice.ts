import { _decorator, Component, Label, Node } from 'cc';
import { LabelSpliceItem } from './LabelSpliceItem';
import { isValid } from 'cc';
const { ccclass, property } = _decorator;

/**所有的Label分离到界面当前节点下面最下层，  */
@ccclass('RenderLabelSplice')
export class RenderLabelSplice extends Component
{

    labelContent: Node = null;

    /**按原节点身份缓存，避免同名节点串组，也不持有已销毁原节点的强引用。 */
    private labelGroups: WeakMap<Node, Node> = new WeakMap<Node, Node>();

    /**节点的层级截断点。 */
    @property({ type: Node, tooltip: "节点的层级截断点。Label层级设置在该节点之前", displayName: "节点层级截断点" })
    LayerUpTo: Node = null;

    @property({ tooltip: "是否自动打开", displayName: "是否自动打开" })
    isAutoOpen: boolean = true;

    onLoad(): void
    {
        if (this.isAutoOpen)
        {
            this.Init();
        }
    }

    public Init(): void
    {
        this.ensureLabelContent();
        this.findAllLabel(this.node);
    }

    /**按当前节点重新收集需要分离的 Label。容器只创建一次。 */
    public Refresh(): void
    {
        if (!isValid(this.node, true)) return;
        if (!isValid(this.labelContent, true))
        {
            this.Init();
            return;
        }
        this.ensureLabelContent();
        this.findAllLabel(this.node);
    }

    private ensureLabelContent(): void
    {
        if (!isValid(this.labelContent, true))
        {
            this.labelGroups = new WeakMap<Node, Node>();
            this.labelContent = new Node("LabelContent");
            this.labelContent.parent = this.node;
            this.labelContent.addComponent(LabelSpliceItem).Ignore = true;
        }
        if (this.LayerUpTo && isValid(this.LayerUpTo, true))
        {
            this.labelContent.setSiblingIndex(this.LayerUpTo.getSiblingIndex() );
        }
    }

    private ensureLabelGroup(root: Node, parent: Node): Node
    {
        let group = this.labelGroups.get(root);
        if (!isValid(group, true))
        {
            group = new Node(root.name);
            group.layer = root.layer;
            group.parent = parent;
            this.labelGroups.set(root, group);
        }
        return group;
    }

    private findAllLabel(root: Node, labelParent: Node = this.labelContent): void
    {
        if (root.getComponent(LabelSpliceItem)?.GroupLabels)
        {
            labelParent = this.ensureLabelGroup(root, labelParent);
        }

        for (let i = 0; i < root.children.length; i++)
        {
            let child = root.children[i];
            if(!isValid(child, true)) continue;
            let labelSpliceItem = child.getComponent(LabelSpliceItem);
            if (labelSpliceItem?.Ignore) continue;


            if (child.getComponent(Label) || labelSpliceItem?.cosplay_AND_SkipChild)
            {
                child.setParent(labelParent, true);
                i--
            }

            if (labelSpliceItem?.cosplay_AND_SkipChild) continue;

            this.findAllLabel(child as Node, labelParent);
        }
    }
}

